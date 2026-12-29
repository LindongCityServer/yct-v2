import type { LocaleCode } from '@yct/contracts';
import type { NextRequest } from 'next/server';
import {
  AssistantProviderError,
  buildAssistantChannelPrompt,
  buildAssistantContextBlock,
  buildAssistantGroupPromptWithoutSite,
  buildAssistantSystemPrompt,
  buildAssistantTimeContext,
  normalizeAssistantPageContext,
  resolveAssistantNavigationContext,
  streamAssistantReply,
  type AssistantChannel,
  type AssistantChatMessage,
  type AssistantPageContext,
  type AssistantProviderMessage,
  type AssistantToolCall,
} from '../../../../lib/assistant/chat';
import {
  buildCurrentLocationPrompt,
  resolveCurrentPlayerLocation,
} from '../../../../lib/assistant/current-location';
import { isEasterEggQuery } from '../../../../lib/assistant/easter-egg';
import { sanitizeAssistantOutput } from '../../../../lib/assistant/output-guard';
import {
  buildFallbackAnswer,
  buildFallbackFollowUps,
  decideAnswerRecovery,
} from '../../../../lib/assistant/answer-fallback';
import { resolveAssistantRequestAuth } from '../../../../lib/assistant/default-key';
import { resolveFastNavigationModel } from '../../../../lib/assistant/fast-answer';
import { consumeAssistantDefaultKeyRateLimit } from '../../../../lib/assistant/default-key-rate-limit';
import {
  buildAssistantIntentPrecheck,
  classifyAssistantIntent,
  isAssistantNavigationPagePath,
  isNearbyIntent,
  resolveAssistantNearbyAnchor,
  shouldEnableTools,
  shouldInjectCurrentLocation,
  shouldInjectPageContext,
  shouldInjectViewerProfile,
  shouldRunAssistantRetrieval,
  type AssistantIntentAction,
  type AssistantIntentReference,
} from '../../../../lib/assistant/intent';
import { readQqAccountContext } from '../../../../lib/assistant/qq-account-context';
import {
  allowedScopesFor,
  buildAssistantScopePrecheck,
  buildAssistantScopePrompt,
  isLindongDisabled,
  normalizeAssistantCapabilities,
} from '../../../../lib/assistant/scope';
import { buildViewerPrompt, resolveViewerProfile } from '../../../../lib/assistant/viewer-role';
import {
  buildAssistantRetrieval,
  createEmptyAssistantRetrieval,
  type AssistantReference,
} from '../../../../lib/assistant/retrieval';
import {
  buildGroundedRetrievalQuery,
  normalizeMessages,
  normalizePreviousReferences,
} from '../../../../lib/assistant/conversation';
import {
  detectScheduleIntent,
  shouldForceScheduleTool,
} from '../../../../lib/assistant/schedule-intent';
import {
  createAssistantTextFilter,
  hasAssistantToolSyntax,
} from '../../../../lib/assistant/tool-syntax-filter';
import { parseDsmlToolCalls } from '../../../../lib/assistant/dsml-tool-calls';
import {
  buildAssistantToolPrompt,
  buildOpenAiToolDefinitions,
  runAssistantTool,
  type AssistantToolCard,
  type AssistantToolReference,
} from '../../../../lib/assistant/tools';
import { readWebAssistantAccess } from '../../../../lib/assistant/web-access';
import {
  QQ_BOT_SIGNATURE_HEADER,
  readQqBotSharedSecret,
  verifyQqBotSignature,
} from '../../../../lib/qq-bot-signature';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const maximumKeyLength = 512;
const maximumToolRounds = 2;
// 引用 chip 过多会挤占回答区域，也会放大模型引用编号出错的概率。
// 预检索最多 10 条，这里留 2 条给工具补充结果。
const maximumReferences = 12;
/** 模型在回答末尾输出追问建议的标记；这里剥离后单独下发给前端。 */
const followUpMarker = '[[followups]]';

/** 正常流式回答与意图预检直出共用同一组 SSE 响应头。 */
const assistantSseHeaders = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-store, no-transform',
  'X-Accel-Buffering': 'no',
  'X-Robots-Tag': 'noindex',
};

interface ChatRequestBody {
  providerId?: unknown;
  model?: unknown;
  locale?: unknown;
  messages?: unknown;
  page?: unknown;
  /** 聊天渠道；网页端不传，QQ 机器人传 qq-group / qq-c2c 以获得更短的回复。 */
  channel?: unknown;
  /** 按群范围；网页端不传，表示所有范围都开启。 */
  capabilities?: unknown;
  /** 上一轮回答使用的引用，仅用于“它/这条/刚才那个”的实体接地。 */
  previousReferences?: unknown;
}

export async function POST(request: NextRequest) {
  const contentLength = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(contentLength) && contentLength > 200_000) {
    return errorResponse(413, 'too_large', '请求内容过大。');
  }

  const visitorKey = request.headers.get('x-yct-provider-key')?.trim() ?? '';
  if (visitorKey.length > maximumKeyLength) {
    return errorResponse(401, 'missing_key', '请先配置你的模型 API Key。');
  }

  // 原始请求体保留给机器人签名校验；网页端与机器人都按同一份 JSON 解析。
  const rawBody = await request.text();
  let body: ChatRequestBody;
  try {
    body = JSON.parse(rawBody) as ChatRequestBody;
  } catch {
    return errorResponse(400, 'invalid_request', '请求格式不正确。');
  }

  // 访问门禁：
  // - 网页版带了自己的模型 Key（BYOK）时允许匿名用户使用模型回答；不能回退站点默认 Key；
  // - 未带 Key 的网页用户仍需登录后才能使用站点默认模型；
  // - QQ 机器人没有浏览器登录态，但必须携带与网页端共享 secret 的 HMAC 签名，
  //   避免浏览器伪造 channel 绕过登录限制。
  const gateChannel = normalizeChannel(body.channel);
  const isBotChannel = gateChannel === 'qq-group' || gateChannel === 'qq-c2c';
  let signedIn = false;
  if (isBotChannel) {
    const botSecret = readQqBotSharedSecret();
    if (!botSecret) {
      return errorResponse(
        503,
        'bot_signature_required',
        '网页端还没有配置机器人共享 secret（YCT_QQ_MATERIAL_SECRET），机器人问一问暂时不可用。',
      );
    }
    const verification = verifyQqBotSignature({
      secret: botSecret,
      signature: request.headers.get(QQ_BOT_SIGNATURE_HEADER),
      body: rawBody,
    });
    if (!verification.ok) {
      return errorResponse(
        401,
        'bot_signature_required',
        '机器人问一问请求缺少有效签名，请升级机器人版本并确认两端共享 secret 一致。',
      );
    }
  } else {
    const access = await readWebAssistantAccess(request);
    signedIn = access.ok;
    if (!access.ok && !visitorKey) {
      return errorResponse(
        access.reason === 'cross_site_embed' ? 403 : 401,
        'login_required',
        '使用站点默认模型需要先用临东通登录；也可以在问一问里配置自己的模型 Key。',
      );
    }
  }

  // 访客 Key 优先；没有时回退到站点默认 Key（如果部署时配置了）。
  const auth = resolveAssistantRequestAuth({
    visitorKey,
    visitorProviderId: body.providerId,
    visitorModel: body.model,
  });
  if (!auth.ok) {
    return errorResponse(auth.status, auth.code, auth.message);
  }
  const { apiKey, provider, model, source } = auth.auth;

  if (source === 'site') {
    const rateLimit = consumeAssistantDefaultKeyRateLimit('chat', resolveClientKey(request));
    if (!rateLimit.allowed) {
      return errorResponse(429, 'rate_limited', '问一问当前使用人数较多，请稍后再试。', {
        'Retry-After': String(rateLimit.retryAfterSeconds),
      });
    }
  }

  const locale = normalizeLocale(body.locale);
  // QQ 的完整回答模式也传能力位，但没有 channel。未传能力位的请求沿用站内问答。
  const capabilities = normalizeAssistantCapabilities(body.capabilities);
  const allowedScopes = capabilities ? allowedScopesFor(capabilities) : undefined;
  const lindongOff = isLindongDisabled(allowedScopes);
  const messages = normalizeMessages(body.messages);
  const previousReferences = lindongOff ? [] : normalizePreviousReferences(body.previousReferences);
  const latestUserMessage = [...messages].reverse().find((message) => message.role === 'user');
  if (!latestUserMessage) {
    return errorResponse(400, 'invalid_request', '请先输入问题。');
  }

  // 页面上下文严格白名单归一；page.navigation 只在网页 /map/navigate 保留，QQ 渠道不接入。
  const page = lindongOff
    ? undefined
    : normalizePageContext(body.page, { allowNavigation: !isBotChannel });
  // 导航页问一问只用于即时语音短答：走快答预算与快答模型（强制思考的 GLM 会回退到 glm-4-flash）。
  const fastNavigation = page ? isAssistantNavigationPagePath(page.pathname) : false;
  const effectiveModel = resolveFastNavigationModel({
    providerId: provider.id,
    model,
    fastNavigation,
  });
  const channel = gateChannel;
  const isGroupChannel = channel === 'qq-group';
  // 群聊和单聊都可以带账号上下文；但 scope 必须和渠道一致，防止把单聊身份带进群聊。
  const rawAccountContext = channel && !lindongOff ? readQqAccountContext(request) : undefined;
  const accountContext =
    channel === 'qq-group'
      ? rawAccountContext?.scope === 'group'
        ? rawAccountContext
        : undefined
      : channel === 'qq-c2c'
        ? rawAccountContext?.scope === 'c2c'
          ? rawAccountContext
          : undefined
        : undefined;
  // QQ 通道与已登录网页通道带身份；匿名 BYOK 网页请求没有账号态，不能读取位置/身份，
  // 也不能调用需要登录的工具（天气等第三方工具仍仅登录用户可用）。
  const authenticated = isBotChannel || signedIn;
  const anonymousWeb = !isBotChannel && !signedIn;
  const [currentLocation, viewer] =
    anonymousWeb || lindongOff
      ? [undefined, { role: 'guest' as const }]
      : await Promise.all([
          resolveCurrentPlayerLocation(request, accountContext),
          resolveViewerProfile(request, accountContext),
        ]);
  const hasVerifiedAccount = viewer.role !== 'guest';
  const hasAccountContext = Boolean(accountContext) || hasVerifiedAccount;
  // 第 0 轮意图分类：只读当前问题，不读历史、不读账号对象，也不用于授权。
  const intent = classifyAssistantIntent({
    query: latestUserMessage.content,
    channel,
    hasAccountContext,
    page,
    highlights: page?.highlights,
    previousReferences,
    previousUserQueries: messages
      .filter((message) => message.role === 'user')
      .slice(0, -1)
      .map((message) => message.content),
    hasLocation: Boolean(currentLocation),
  });
  // 先判断范围，关闭的玩家位置/身份查询不能触发绑定提示或地图引导。
  const scopePrecheck = buildAssistantScopePrecheck({
    result: intent,
    capabilities,
    hasHistory: messages.filter((message) => message.role === 'user').length > 1,
  });
  if (scopePrecheck) {
    return buildDirectAssistantReply(scopePrecheck.text, [], scopePrecheck.reasonCode);
  }
  const precheck = buildAssistantIntentPrecheck({
    result: intent,
    channel,
    lindongOff,
    hasAccountContext,
    hasVerifiedAccount,
    hasLocation: Boolean(currentLocation),
  });
  if (precheck) {
    return buildDirectAssistantReply(
      precheck.text,
      precheck.references,
      precheck.reasonCode,
      precheck.action,
    );
  }

  // 这里的班次槽位只适用于临东服，不能把现实地铁的首末班强制送去查服内时刻表。
  const scheduleIntent =
    capabilities?.transit === false
      ? undefined
      : detectScheduleIntent(latestUserMessage.content, { previousReferences });
  // 只有关键槽位（起终点/班次号/线路）确定时才把结构化槽位写进提示词与强制调用；
  // 只命中“机场/船票”等泛词时交给模型正常判断，避免抢答成班次查询。
  const actionableScheduleIntent = scheduleIntent?.actionable ? scheduleIntent : undefined;
  const includeCurrentLocation = !lindongOff && shouldInjectCurrentLocation(intent);
  const includePageContext = !lindongOff && shouldInjectPageContext(intent);
  // 只有本意图会注入页面上下文时，才把归一后的导航快照交给检索与只读工具；
  // 寒暄/服务器状态等不拿导航资料，QQ 渠道的 page.navigation 已在归一阶段丢弃。
  const navigationContext = includePageContext
    ? resolveAssistantNavigationContext(page)
    : undefined;
  const locationPrivacy = isGroupChannel ? 'fuzzy' : 'exact';
  // 寒暄、服务器状态和身份问题不检索；彩蛋问法例外，保留原有的彩蛋资料。
  const runRetrieval =
    !lindongOff &&
    (shouldRunAssistantRetrieval(intent) || isEasterEggQuery(latestUserMessage.content));
  const retrievalStartedAt = Date.now();
  const retrieval = runRetrieval
    ? await buildAssistantRetrieval(
        buildGroundedRetrievalQuery(messages, previousReferences),
        locale,
        {
          pathname: includePageContext ? page?.pathname : undefined,
          highlights: includePageContext ? page?.highlights : undefined,
          currentLocation: includeCurrentLocation ? currentLocation : undefined,
          currentLocationIntent: includeCurrentLocation,
          locationPrivacy,
          nearbyIntent: isNearbyIntent(intent),
          nearbyAnchor: resolveAssistantNearbyAnchor(intent),
          navigation: navigationContext,
          scheduleIntent,
        },
      )
    : createEmptyAssistantRetrieval();
  const retrievalMs = Date.now() - retrievalStartedAt;
  const baseSystemPrompt = lindongOff
    ? buildAssistantGroupPromptWithoutSite(locale, channel)
    : buildAssistantSystemPrompt(locale);
  // 导航页问一问只用于即时语音短答：明确要求一句话结论，避免模型展示思考过程。
  const fastNavigationPrompt = fastNavigation
    ? '这是导航页的即时语音问答：直接输出最终的一句话短答（约 60–80 字），不要展示思考/推理过程，不要分点或展开解释；只依据当前导航上下文与资料。'
    : '';
  // 渠道提示放在工具规则之后，用来覆盖网页专属的 Markdown、引用编号和卡片格式。
  const channelPrompt = channel && !lindongOff ? buildAssistantChannelPrompt(channel) : '';
  const scopePrompt = buildAssistantScopePrompt(capabilities);
  const plainSystemPrompt = [baseSystemPrompt, fastNavigationPrompt, channelPrompt, scopePrompt]
    .filter(Boolean)
    .join('\n\n');
  // 未登录渠道拿不到外部接口工具：明确告诉模型不要编造天气等第三方数据。
  const authPrompt = authenticated
    ? ''
    : '天气等需要调用第三方数据接口的工具仅对登录用户开放。当前渠道没有用户登录态，不要编造天气等第三方数据；如需查询，提示用户登录网页版问一问后再试。';
  const systemPromptWithTools = [
    baseSystemPrompt,
    fastNavigationPrompt,
    '',
    '工具使用规则：',
    ...(lindongOff
      ? ['查询实时信息时只使用下列现实工具，每轮最多调用 3 个；未查到就说明无法确认，不要猜测。']
      : [
          '1. 站内资料不足以回答，或需要精确的距离、时刻、班次、公告原文时，调用工具获取，不要猜测。',
          '2. 资料已经能回答时不要调用工具；每轮最多调用 3 个工具。',
          '3. 工具结果会附带引用编号，回答时继续用 [编号] 引用；不要编造编号。',
        ]),
    buildAssistantToolPrompt(authenticated, allowedScopes),
    authPrompt,
    channelPrompt,
    scopePrompt,
  ]
    .filter(Boolean)
    .join('\n')
    .trimEnd();
  // 时间、身份、页面与检索资料都属于会变化的内容，只拼进最后一条用户消息，
  // 系统提示与历史记录保持不变，模型的前缀缓存才能持续命中。
  const viewerPrompt =
    !lindongOff && shouldInjectViewerProfile(intent) ? buildViewerPrompt(viewer, { channel }) : '';
  const currentLocationPrompt = includeCurrentLocation
    ? buildCurrentLocationPrompt(currentLocation, { fuzzy: isGroupChannel })
    : '';
  const contextBlock = lindongOff
    ? buildAssistantTimeContext()
    : buildAssistantContextBlock({
        retrieval,
        page: includePageContext ? page : undefined,
        viewerPrompt: [viewerPrompt, currentLocationPrompt].filter(Boolean).join('\n'),
        previousReferences,
        scheduleIntent: actionableScheduleIntent,
      });
  const encoder = new TextEncoder();
  const abortController = new AbortController();
  const abortFromClient = () => abortController.abort();
  request.signal.addEventListener('abort', abortFromClient, { once: true });

  let streamClosed = false;
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: string, data: unknown) => {
        if (streamClosed) {
          return;
        }
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };

      // 引用与卡片在工具调用过程中会继续增加，前端按事件里的完整列表替换即可。
      const mergedReferences: AssistantReference[] = [];
      const mergedCards: AssistantToolCard[] = [];
      const seenReferences = new Set<string>();
      const seenCards = new Set<string>();
      const rememberReference = (reference: AssistantReference | AssistantToolReference) => {
        const key = `${reference.source}:${reference.href ?? reference.title}`;
        if (seenReferences.has(key) || mergedReferences.length >= maximumReferences) {
          return false;
        }
        seenReferences.add(key);
        mergedReferences.push({ ...reference, id: mergedReferences.length + 1 });
        return true;
      };
      for (const reference of retrieval.references) {
        rememberReference(reference);
      }
      const addToolReferences = (references: AssistantToolReference[]): string => {
        const start = mergedReferences.length;
        for (const reference of references) {
          rememberReference(reference);
        }
        return mergedReferences
          .slice(start)
          .map(
            (reference) =>
              `[${reference.id}] ${reference.source}：${reference.title}${
                reference.snippet ? ` · ${reference.snippet}` : ''
              }`,
          )
          .join('\n');
      };
      const addToolCards = (cards: AssistantToolCard[] | undefined) => {
        for (const card of cards ?? []) {
          const key = toolCardKey(card);
          if (seenCards.has(key) || mergedCards.length >= 4) {
            continue;
          }
          seenCards.add(key);
          mergedCards.push(card);
        }
      };

      const providerMessages: AssistantProviderMessage[] = messages.map((message) => ({
        role: message.role,
        content: message.content,
      }));
      // 检索资料等易变上下文只拼在最后一条用户消息开头，历史消息保持原样。
      for (let index = providerMessages.length - 1; index >= 0; index -= 1) {
        const message = providerMessages[index];
        if (message?.role !== 'user') {
          continue;
        }
        providerMessages[index] = {
          role: 'user',
          content: `${contextBlock}\n\n---\n\n用户问题：${message.content ?? ''}`,
        };
        break;
      }
      const toolDefinitions = buildOpenAiToolDefinitions(
        intent.toolHints,
        allowedScopes,
        authenticated,
      );
      let toolsEnabled = toolDefinitions.length > 0 && shouldEnableTools(intent);
      let round = 0;
      let toolRounds = 0;
      let firstTokenMs: number | undefined;
      let finalFollowUps: string[] = [];
      // 强制班次查询只在槽位确定且意图确实是班次类问题时启用；
      // 周边/路线/站内帮助/反馈类问法即使夹带“机场/船票”也交给模型正常调用工具。
      let forcedScheduleToolPending = shouldForceScheduleTool({
        scheduleIntent,
        intent,
        query: latestUserMessage.content,
      });
      let toolSyntaxRetried = false;
      // 空/截断输出只原样重试一次；仍失败才走渠道感知的兜底，不改提示与工具。
      let degradedAttempt = false;
      let usedDeterministicFallback = false;
      // 只有“本轮不调用工具”的导航短答才允许客户端在第一句完整时提前播报；
      // 工具调用/重试/输出校验都可能 reset 或替换首句，避免提前播报尚未校验的内容。
      const earlyAnswer = fastNavigation && !toolsEnabled && !forcedScheduleToolPending;

      send('meta', {
        references: mergedReferences,
        sourceStatus: retrieval.sourceStatus,
        asOf: retrieval.asOf,
        generatedAt: retrieval.generatedAt,
        outcome: retrieval.outcome,
        failedSources: retrieval.failedSources,
        similarNames: retrieval.similarNames,
        provider: provider.id,
        model: effectiveModel,
        earlyAnswer,
        routing: {
          intent: intent.intent,
          confidence: intent.confidence,
          reasonCode: intent.reasonCode,
        },
      });

      try {
        while (true) {
          let roundText = '';
          let visibleText = '';
          let toolCalls: AssistantToolCall[] = [];
          const useTools = toolsEnabled && toolRounds < maximumToolRounds;
          if (forcedScheduleToolPending && useTools) {
            const toolName = scheduleIntent!.preferredTool;
            const outcome = await runAssistantTool(toolName, scheduleIntent!.toolInput, {
              locale,
              pathname: page?.pathname,
              currentLocation: includeCurrentLocation ? currentLocation : undefined,
              navigation: navigationContext,
              allowedScopes,
              authenticated,
            });
            const addedReferences = addToolReferences(outcome.result.references);
            addToolCards(outcome.result.cards);
            providerMessages.push({
              role: 'user',
              content: [
                `已按确定性槽位强制调用 ${toolName}，不要再用自然语言日期猜测或重复整句检索。`,
                outcome.result.summary,
                addedReferences ? `可直接引用的条目：\n${addedReferences}` : '',
              ]
                .filter(Boolean)
                .join('\n'),
            });
            if (mergedReferences.length > 0) {
              send('references', { references: mergedReferences });
            }
            if (mergedCards.length > 0) {
              send('cards', { cards: mergedCards });
            }
            forcedScheduleToolPending = false;
            // 工具结果已经写入 providerMessages；再让模型基于结果直接组织最终回答。
            continue;
          }
          const textFilter = createAssistantTextFilter();
          const followUpSplitter = createFollowUpSplitter();
          let roundFollowUps: string[] = [];
          try {
            for await (const event of streamAssistantReply({
              provider,
              model: effectiveModel,
              apiKey,
              messages: providerMessages,
              // 关闭工具时同时去掉工具清单，避免模型继续输出工具调用语法。
              systemPrompt: useTools ? systemPromptWithTools : plainSystemPrompt,
              tools: useTools ? toolDefinitions : undefined,
              signal: abortController.signal,
              fastNavigation,
            })) {
              if (event.type === 'text') {
                firstTokenMs ??= Date.now() - retrievalStartedAt;
                roundText += event.text;
                const visible = textFilter.push(followUpSplitter.push(event.text));
                if (visible) {
                  visibleText += visible;
                  send('delta', { text: visible });
                }
              } else {
                toolCalls = event.calls;
              }
            }
          } catch (error) {
            // 部分模型服务不认 tools 字段，退回纯资料回答。
            if (toolsEnabled && toolRounds === 0 && isToolsUnsupported(error)) {
              toolsEnabled = false;
              providerMessages.splice(
                0,
                providerMessages.length,
                ...flattenToolHistory(providerMessages),
              );
              send('reset', { reason: 'tools_unsupported' });
              continue;
            }
            throw error;
          }

          const splitTail = followUpSplitter.flush();
          roundFollowUps = splitTail.followUps;
          const tail = `${splitTail.text ? textFilter.push(splitTail.text) : ''}${textFilter.flush()}`;
          if (tail) {
            visibleText += tail;
            send('delta', { text: tail });
          }

          // 模型把工具调用语法当成正文吐出来时，这一轮的文字整体作废：
          // 只做行级清洗会留下 `东港`、`2026-12-05` 这类参数残片，比报错更伤体验。
          // 首轮先关掉工具重答一次；重答仍出现标记或工具已关闭时直接报错。
          const sawToolSyntax = textFilter.sawToolSyntax || hasAssistantToolSyntax(visibleText);
          if (process.env.YCT_ASSISTANT_DEBUG_TOOLSYNTAX === '1' && sawToolSyntax) {
            console.warn(
              '[assistant-toolsyntax]',
              JSON.stringify({
                round,
                toolsEnabled,
                useTools,
                roundText: roundText.slice(0, 600),
                visibleText: visibleText.slice(0, 300),
              }),
            );
          }
          if (sawToolSyntax) {
            const recoveredCalls = toolsEnabled ? parseDsmlToolCalls(roundText) : [];
            send('reset', { reason: 'tool_syntax' });
            if (recoveredCalls.length > 0 && toolRounds < maximumToolRounds) {
              // 模型把工具调用写成了正文：把 DSML 解析回正常的工具调用继续执行，
              // 既避免泄漏标记，也不会白白丢掉这次工具查询。
              toolCalls = recoveredCalls;
              roundText = '';
              visibleText = '';
            } else if (toolsEnabled && !toolSyntaxRetried) {
              toolSyntaxRetried = true;
              toolsEnabled = false;
              // 关掉工具后必须把历史里的 tool_calls/tool 消息摊平成普通文本：
              // DeepSeek 看到“有工具调用历史但本次没给 tools”时会继续把 DSML 当正文输出。
              const flattened = flattenToolHistory(providerMessages);
              providerMessages.splice(0, providerMessages.length, ...flattened);
              providerMessages.push({
                role: 'user',
                content:
                  '（系统提示：上一次输出把工具调用标记当成了正文，已作废。本轮不要输出任何工具调用标记或计划，直接依据已有资料给出最终回答。）',
              });
              continue;
            } else {
              throw new AssistantProviderError(502, '模型回答里混入了工具调用标记，请重试。');
            }
          }

          // 输出后校验：白名单外域名、缺少 Wiki 依据的“Wiki 没有”、否定句挂引用。
          // 已经流式显示的文字用 reset 收回，再下发修正后的完整正文。
          if (toolCalls.length === 0 && isMeaningfulAssistantText(visibleText)) {
            const guarded = sanitizeAssistantOutput(visibleText, mergedReferences);
            if (guarded.changed) {
              if (process.env.YCT_ASSISTANT_DEBUG_OUTPUT_GUARD === '1') {
                console.warn('[assistant-output-guard]', JSON.stringify(guarded.issues));
              }
              send('reset', { reason: 'output_guard' });
              send('delta', { text: guarded.text });
              visibleText = guarded.text;
            }
          }

          // 只识别真正空/截断的回答；正常以 [1]、表格结尾不触发 reset。
          const recovery = decideAnswerRecovery({
            text: visibleText,
            hadToolCalls: toolCalls.length > 0,
            retried: degradedAttempt,
          });
          if (recovery.action !== 'accept') {
            if (recovery.action === 'retry') {
              degradedAttempt = true;
              send('reset', {
                reason: recovery.state === 'empty' ? 'empty_answer' : 'truncated_answer',
              });
              // 不改系统提示、渠道提示与工具开关，原样重试一次。
              continue;
            }
            send('reset', { reason: 'answer_fallback' });
            send('delta', {
              text: buildFallbackAnswer({
                references: mergedReferences,
                locale,
                channel,
                lindongOff,
              }),
            });
            finalFollowUps = buildFallbackFollowUps(locale, channel);
            usedDeterministicFallback = true;
            break;
          }

          if (toolCalls.length === 0 || toolRounds >= maximumToolRounds) {
            finalFollowUps = roundFollowUps;
            break;
          }

          // 模型决定先调工具，丢掉这一轮已经吐出的半句话，避免和最终回答叠在一起。
          if (visibleText) {
            send('reset', { reason: 'tool_call' });
          }
          providerMessages.push({
            role: 'assistant',
            content: roundText || null,
            tool_calls: toolCalls,
          });

          for (const call of toolCalls.slice(0, 3)) {
            const outcome = await runAssistantTool(
              call.function.name,
              parseToolArguments(call.function.arguments),
              {
                locale,
                pathname: page?.pathname,
                currentLocation: includeCurrentLocation ? currentLocation : undefined,
                navigation: navigationContext,
                allowedScopes,
                authenticated,
              },
            );
            const addedReferences = addToolReferences(outcome.result.references);
            addToolCards(outcome.result.cards);
            providerMessages.push({
              role: 'tool',
              tool_call_id: call.id,
              content: [
                outcome.result.summary,
                addedReferences ? `可直接引用的条目：\n${addedReferences}` : '',
              ]
                .filter(Boolean)
                .join('\n'),
            });
          }
          if (mergedReferences.length > 0) {
            send('references', { references: mergedReferences });
          }
          if (mergedCards.length > 0) {
            send('cards', { cards: mergedCards });
          }

          round += 1;
          toolRounds += 1;
        }
        if (finalFollowUps.length > 0) {
          send('followups', { items: finalFollowUps });
        }
        // 分段耗时埋点：只记录数值，不包含用户问题或模型正文。
        console.info(
          '[assistant-latency]',
          JSON.stringify({
            provider: provider.id,
            model: effectiveModel,
            references: mergedReferences.length,
            contextLength: contextBlock.length,
            retrievalMs,
            firstTokenMs,
            totalMs: Date.now() - retrievalStartedAt,
            toolRounds,
            degraded: degradedAttempt,
            deterministicFallback: usedDeterministicFallback,
          }),
        );
        send('done', { ok: true });
      } catch (error) {
        const providerError = error instanceof AssistantProviderError ? error : undefined;
        const message = providerError?.message ?? '问一问暂时不可用，请稍后再试。';
        send('error', {
          code: providerError?.kind ?? 'unknown',
          status: providerError?.status ?? 500,
          message,
          references: mergedReferences,
        });
      } finally {
        streamClosed = true;
        request.signal.removeEventListener('abort', abortFromClient);
        try {
          controller.close();
        } catch {
          // 客户端主动取消时流可能已经关闭。
        }
      }
    },
    cancel() {
      streamClosed = true;
      abortController.abort();
    },
  });

  return new Response(stream, {
    headers: assistantSseHeaders,
  });
}

/**
 * 意图预检的直出回答：仍然走 SSE，网页和 QQ 机器人不需要区分普通回答与预检。
 * 这些句子是确定性文案，不调用模型，也不会编造账号数据。
 */
function buildDirectAssistantReply(
  text: string,
  references: AssistantIntentReference[],
  reasonCode: string,
  action?: AssistantIntentAction,
): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (event: string, data: unknown) => {
        controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
      };
      send('meta', {
        references: references.map((reference, index) => ({ ...reference, id: index + 1 })),
        sourceStatus: 'ready',
        generatedAt: new Date().toISOString(),
        ...(action ? { action } : {}),
        routing: {
          intent: 'precheck',
          confidence: 'high',
          reasonCode,
        },
      });
      send('delta', { text });
      send('done', { ok: true });
      controller.close();
    },
  });

  return new Response(stream, {
    headers: assistantSseHeaders,
  });
}

/** 清洗后至少要有中文、英文单词或数字，纯符号不算有效回答。 */
function isMeaningfulAssistantText(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) {
    return false;
  }
  if (/[\u4e00-\u9fff]/.test(trimmed)) {
    return true;
  }
  return /[a-z]{2,}/i.test(trimmed) || /\d/.test(trimmed);
}

/**
 * 卡片去重 key：模型多轮调用同一工具时只保留一张。
 * 天气按地点 + 更新时间去重；wttr.in 没有更新时间时退回首日标签。
 */
function toolCardKey(card: AssistantToolCard): string {
  switch (card.type) {
    case 'station':
      return `station:${card.name}`;
    case 'train':
      return `train:${card.trainCode}:${card.date}`;
    case 'weather':
      return `weather:${card.place}:${card.updatedAt || card.days[0]?.label || ''}`;
    case 'list':
      return `list:${card.title}:${card.eyebrow}`;
    case 'board':
    default:
      return `board:${card.stationCode}:${card.date}:${card.direction}`;
  }
}

/** 渠道是封闭枚举：只接受 QQ 群聊/单聊，避免被当成任意提示词注入。 */
function normalizeChannel(value: unknown): AssistantChannel | undefined {
  return value === 'qq-group' || value === 'qq-c2c' ? value : undefined;
}

function normalizeLocale(value: unknown): LocaleCode {
  return value === 'zh-Hant' || value === 'en' ? value : 'zh-CN';
}

/**
 * 页面上下文白名单归一：实现放在 chat.ts 的纯函数里（便于单测），
 * 这里保留原函数名并显式传入是否允许 navigation（QQ 渠道一律不允许）。
 */
function normalizePageContext(
  value: unknown,
  options: { allowNavigation?: boolean } = {},
): AssistantPageContext | undefined {
  return normalizeAssistantPageContext(value, options);
}

function parseToolArguments(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

/**
 * 关掉工具重答前，把历史里的 `tool_calls` / `tool` 消息摊平成普通文本。
 *
 * 部分模型（实测 DeepSeek V4）在「历史里有工具调用、本次请求却没给 tools」时，
 * 会继续按训练格式输出 `<｜｜DSML｜｜ invoke ...>` 文本，清洗后仍可能留下参数残片。
 * 把工具结果改成普通的 user 文本，既保留资料，又避免这种“半工具态”请求。
 */
function flattenToolHistory(messages: AssistantProviderMessage[]): AssistantProviderMessage[] {
  const flattened: AssistantProviderMessage[] = [];
  for (const message of messages) {
    if (message.role === 'tool') {
      const content = typeof message.content === 'string' ? message.content.trim() : '';
      if (content) {
        flattened.push({ role: 'user', content: `（已有工具查询结果：${content}）` });
      }
      continue;
    }
    if (message.role === 'assistant' && message.tool_calls?.length) {
      const content = typeof message.content === 'string' ? message.content.trim() : '';
      if (content) {
        flattened.push({ role: 'assistant', content });
      }
      continue;
    }
    flattened.push(message);
  }
  return flattened;
}

/** 部分服务商不接受 tools 字段，用 4xx 区分“参数不支持”和额度/鉴权问题。 */
function isToolsUnsupported(error: unknown): boolean {
  return (
    error instanceof AssistantProviderError &&
    (error.status === 400 || error.status === 404 || error.status === 422)
  );
}

interface AssistantFollowUpSplitter {
  push(chunk: string): string;
  flush(): { text: string; followUps: string[] };
}

/**
 * 把回答末尾的追问建议行从正文里剥离：标记之后的内容不再下发，
 * 收尾时再解析成追问列表。标记可能被拆到两个 chunk 中，因此保留较短尾部等待下一块。
 */
function createFollowUpSplitter(): AssistantFollowUpSplitter {
  let carry = '';
  let buffer = '';
  let active = false;

  return {
    push(chunk) {
      if (active) {
        buffer += chunk;
        return '';
      }

      carry += chunk;
      const index = carry.indexOf(followUpMarker);
      if (index >= 0) {
        const visible = carry.slice(0, index);
        buffer = carry.slice(index + followUpMarker.length);
        carry = '';
        active = true;
        return visible;
      }

      const hold = Math.min(followUpMarker.length - 1, carry.length);
      if (hold === 0) {
        return carry;
      }
      const visible = carry.slice(0, carry.length - hold);
      carry = carry.slice(carry.length - hold);
      return visible;
    },
    flush() {
      const visible = active ? '' : carry;
      carry = '';
      const followUps = active ? parseFollowUps(buffer) : [];
      buffer = '';
      active = false;
      return { text: visible, followUps };
    },
  };
}

/** 解析追问 JSON 数组；模型输出不合规时安静忽略，不影响正文回答。 */
function parseFollowUps(raw: string): string[] {
  const start = raw.indexOf('[');
  const end = raw.lastIndexOf(']');
  if (start < 0 || end <= start) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw.slice(start, end + 1)) as unknown;
    if (!Array.isArray(parsed)) {
      return [];
    }

    const seen = new Set<string>();
    const items: string[] = [];
    for (const item of parsed) {
      if (typeof item !== 'string') {
        continue;
      }
      const text = item.replace(/\s+/g, ' ').trim().slice(0, 30);
      if (text.length < 2 || seen.has(text)) {
        continue;
      }
      seen.add(text);
      items.push(text);
      if (items.length >= 3) {
        break;
      }
    }
    return items;
  } catch {
    return [];
  }
}

function errorResponse(
  status: number,
  code: string,
  message: string,
  extraHeaders: Record<string, string> = {},
) {
  return Response.json(
    { error: { code, message } },
    {
      status,
      headers: {
        'Cache-Control': 'no-store',
        'X-Robots-Tag': 'noindex',
        ...extraHeaders,
      },
    },
  );
}

/** 站点默认 Key 的进程内限流按来源 IP 计数。 */
function resolveClientKey(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || request.headers.get('x-real-ip')?.trim() || 'anonymous';
}
