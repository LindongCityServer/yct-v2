import type { LocaleCode } from '@yct/contracts';
import { appPath } from '../app-paths';
import { getAssistantProvider, type AssistantProviderId } from '../assistant/providers';
import { readAssistantConfig, type AssistantConfig } from '../client-assistant-config';
import { AssistantVoiceError } from '../client-assistant-voice';
import type { CommonMessageKey } from '../client-i18n';
import {
  navigationAskMaxQuestionLength,
  type NavigationAskFallbackAction,
  type NavigationAskPageContext,
  type NavigationAskTranslate,
} from './types';

/**
 * 导航页问一问的请求/解析纯逻辑：
 * - 模型运行时解析（访客 Key 优先、站点默认 Key 兜底）；
 * - `/api/assistant/chat` 请求体构造（单轮、无历史、无 channel、page 带 navigation）；
 * - 轻量 SSE 解析（只累积 delta；reset 清空；忽略 references/cards/followups）；
 * - 单句截断（第一句 + 约 60–80 字上限；英文按 120 字符）；
 * - 语音/模型错误到本地文案与兜底链接的映射。
 */

// ---------------------------------------------------------------------------
// 模型运行时（与全局面板同一口径）
// ---------------------------------------------------------------------------

export interface NavigationAskRuntime {
  providerId: AssistantProviderId;
  model: string;
  apiKey?: string;
  source: 'visitor' | 'site';
}

export interface NavigationAskSiteDefault {
  providerId: AssistantProviderId;
  model: string;
  /** 站点默认模型只对已登录用户开放；匿名用户必须自带模型 Key。 */
  signedIn: boolean;
}

/**
 * 访客自己的配置优先；没有时仅在已登录时回退站点默认模型；
 * 匿名且没有自带 Key 时返回 null（由调用方提示配置 Key 或登录）。
 */
export function selectNavigationAskRuntime(
  visitor: AssistantConfig | null,
  siteDefault: NavigationAskSiteDefault | null,
): NavigationAskRuntime | null {
  if (visitor?.apiKey) {
    return {
      providerId: visitor.providerId,
      model: visitor.model,
      apiKey: visitor.apiKey,
      source: 'visitor',
    };
  }
  if (siteDefault?.signedIn) {
    return {
      providerId: siteDefault.providerId,
      model: siteDefault.model,
      source: 'site',
    };
  }
  return null;
}

/**
 * 语音转写 / 合成使用的访客配置：跟随访客自己的模型服务商与 Key。
 * 未配置访客 Key（已登录用户）时返回 undefined，由服务端回退站点默认语音 Key；
 * 匿名且没有访客 Key 时服务端会拒绝，前端应引导先配置 Key。
 */
export function resolveNavigationAskVoiceConfig(
  visitor: AssistantConfig | null,
): { providerId: AssistantProviderId; apiKey: string } | undefined {
  if (!visitor?.apiKey) {
    return undefined;
  }
  return { providerId: visitor.providerId, apiKey: visitor.apiKey };
}

/** 读取站点默认模型配置；没有配置或接口不可用时返回 null。 */
export async function readNavigationAskSiteDefault(): Promise<NavigationAskSiteDefault | null> {
  try {
    const response = await fetch(appPath('/api/assistant/config'), { cache: 'no-store' });
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as {
      defaultKeyAvailable?: unknown;
      providerId?: unknown;
      model?: unknown;
      signedIn?: unknown;
    };
    if (payload?.defaultKeyAvailable !== true) {
      return null;
    }
    const provider =
      typeof payload.providerId === 'string' ? getAssistantProvider(payload.providerId) : undefined;
    if (!provider) {
      return null;
    }
    const model =
      typeof payload.model === 'string' && payload.model.trim()
        ? payload.model.trim()
        : provider.defaultModel;
    return { providerId: provider.id, model, signedIn: payload.signedIn === true };
  } catch {
    return null;
  }
}

export async function resolveNavigationAskRuntime(): Promise<NavigationAskRuntime | null> {
  const [visitor, siteDefault] = await Promise.all([
    readAssistantConfig().catch(() => null),
    readNavigationAskSiteDefault(),
  ]);
  return selectNavigationAskRuntime(visitor, siteDefault);
}

// ---------------------------------------------------------------------------
// `/api/assistant/chat` 请求构造
// ---------------------------------------------------------------------------

export interface NavigationAskChatBody {
  providerId: AssistantProviderId;
  model: string;
  locale: LocaleCode;
  messages: Array<{ role: 'user'; content: string }>;
  page: NavigationAskPageContext;
}

export interface NavigationAskChatRequest {
  url: string;
  headers: Record<string, string>;
  body: NavigationAskChatBody;
}

/** 只保留当前这一问：不带历史、不带上一轮引用、不带 channel/群上下文。 */
export function buildNavigationAskChatRequest(input: {
  runtime: NavigationAskRuntime;
  locale: LocaleCode;
  question: string;
  page: NavigationAskPageContext;
}): NavigationAskChatRequest {
  const question = normalizeNavigationAskQuestion(input.question);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'text/event-stream',
  };
  if (input.runtime.apiKey) {
    headers['x-yct-provider-key'] = input.runtime.apiKey;
  }
  return {
    url: appPath('/api/assistant/chat'),
    headers,
    body: {
      providerId: input.runtime.providerId,
      model: input.runtime.model,
      locale: input.locale,
      messages: [{ role: 'user', content: question }],
      page: input.page,
    },
  };
}

export function normalizeNavigationAskQuestion(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, navigationAskMaxQuestionLength);
}

// ---------------------------------------------------------------------------
// 兜底链接
// ---------------------------------------------------------------------------

/** 完整问一问：`/ask?q=问题`；没有问题时落到 `/ask`（离开导航页，不带导航上下文）。 */
export function buildNavigationAskAskHref(question?: string): string {
  const clean = normalizeNavigationAskQuestion(question ?? '');
  return clean ? appPath(`/ask?q=${encodeURIComponent(clean)}`) : appPath('/ask');
}

export function buildNavigationAskSettingsHref(): string {
  return appPath('/account');
}

export function buildNavigationAskLoginHref(): string {
  return appPath('/api/auth/ldpass/start');
}

// ---------------------------------------------------------------------------
// SSE 解析（只累积 delta）
// ---------------------------------------------------------------------------

export interface NavigationAskSseEvent {
  event: string;
  data: unknown;
}

/** 解析一个以空行分隔的 SSE 事件块；无数据或 JSON 非法时返回 null（与全局面板一致）。 */
export function parseNavigationAskSseBlock(block: string): NavigationAskSseEvent | null {
  let event = 'message';
  const dataLines: string[] = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) {
      event = line.slice(6).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice(5).trim());
    }
  }
  if (dataLines.length === 0) {
    return null;
  }
  try {
    return { event, data: JSON.parse(dataLines.join('\n')) };
  } catch {
    return null;
  }
}

export interface NavigationAskSseParser {
  push(chunk: string): NavigationAskSseEvent[];
  flush(): NavigationAskSseEvent[];
}

/** 增量 SSE 解析器：支持事件跨 chunk 切分与 `\r\n` 换行。 */
export function createNavigationAskSseParser(): NavigationAskSseParser {
  let buffer = '';
  const parseBlocks = (final: boolean): NavigationAskSseEvent[] => {
    const events: NavigationAskSseEvent[] = [];
    let boundary = buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const parsed = parseNavigationAskSseBlock(block);
      if (parsed) {
        events.push(parsed);
      }
      boundary = buffer.indexOf('\n\n');
    }
    if (final && buffer.trim()) {
      const parsed = parseNavigationAskSseBlock(buffer);
      buffer = '';
      if (parsed) {
        events.push(parsed);
      }
    }
    return events;
  };

  return {
    push(chunk: string): NavigationAskSseEvent[] {
      buffer = `${buffer}${chunk}`.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
      return parseBlocks(false);
    },
    flush(): NavigationAskSseEvent[] {
      return parseBlocks(true);
    },
  };
}

export interface NavigationAskStreamError {
  code: string;
  message?: string;
}

export interface NavigationAskStreamResult {
  text: string;
  error?: NavigationAskStreamError;
}

/**
 * 消费 `/api/assistant/chat` 的 SSE 流：
 * - 只累积 `delta` 文本；`reset` 清空已累积文本（模型改调工具时丢弃半句）；
 * - `error` 事件立即停止读取并返回错误码（由调用方映射文案）；
 * - `meta` / `references` / `cards` / `followups` / `done` 一律忽略：浮层不渲染引用、卡片、追问。
 */
export async function consumeNavigationAskStream(
  response: Response,
  options: {
    onDelta?: (delta: string, accumulated: string) => void;
    /** `meta` 事件：服务端告知是否允许“首句完整即提前播报”（仅无工具的导航短答）。 */
    onMeta?: (meta: { earlyAnswer: boolean }) => void;
  } = {},
): Promise<NavigationAskStreamResult> {
  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('模型没有返回可读的内容。');
  }

  const decoder = new TextDecoder();
  const parser = createNavigationAskSseParser();
  let text = '';
  let error: NavigationAskStreamError | undefined;

  const handle = (events: NavigationAskSseEvent[]) => {
    for (const { event, data } of events) {
      if (event === 'delta') {
        const delta = (data as { text?: unknown } | null)?.text;
        if (typeof delta === 'string' && delta) {
          text += delta;
          options.onDelta?.(delta, text);
        }
      } else if (event === 'meta') {
        const meta = (data ?? {}) as { earlyAnswer?: unknown };
        options.onMeta?.({ earlyAnswer: meta.earlyAnswer === true });
      } else if (event === 'reset') {
        text = '';
      } else if (event === 'error') {
        const payload = (data ?? {}) as { code?: unknown; message?: unknown };
        error = {
          code: typeof payload.code === 'string' && payload.code ? payload.code : 'unknown',
          ...(typeof payload.message === 'string' && payload.message
            ? { message: payload.message }
            : {}),
        };
      }
    }
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    handle(parser.push(decoder.decode(value, { stream: true })));
    if (error) {
      try {
        await reader.cancel();
      } catch {
        // 客户端已取消/流已关闭时忽略。
      }
      return { text: '', error };
    }
  }
  handle(parser.push(decoder.decode()));
  handle(parser.flush());

  return error ? { text: '', error } : { text };
}

// ---------------------------------------------------------------------------
// 回答截断：只显示第一句、约 60–80 字（英文 120 字符），不保留全文
// ---------------------------------------------------------------------------

/** 中文（简体/繁体）单句上限：约 60–80 字。 */
export const navigationAskAnswerMaxChars = 80;

/** 英文单句上限：80 个拉丁字符信息量明显少于 80 个汉字，放宽到 120。 */
export const navigationAskEnglishAnswerMaxChars = 120;

export function resolveNavigationAskAnswerMaxChars(locale: LocaleCode): number {
  return locale === 'en' ? navigationAskEnglishAnswerMaxChars : navigationAskAnswerMaxChars;
}

/**
 * 把模型/本地回答整理成浮层显示的单句：
 * 去掉 ```ui 卡片、代码块、[[followups]]、引用编号与 Markdown 装饰，只取第一句；
 * 超过上限时在分句标点/空格处截断并加省略号（总长不超过 maxChars）。
 * 不保留全文、不提供展开。
 */
export function extractNavigationAskSentence(
  raw: string,
  maxChars: number = navigationAskAnswerMaxChars,
): string {
  if (typeof raw !== 'string') {
    return '';
  }
  const limit = Math.max(8, Math.floor(maxChars));
  const text = normalizeNavigationAskAnswerText(raw);
  if (!text) {
    return '';
  }

  const sentence = takeFirstSentence(text) ?? text;
  if (sentence.length <= limit) {
    return sentence;
  }
  return truncateNavigationAskSentence(sentence, limit);
}

/**
 * 流式回答中提前取“已经完整的第一句”：只有第一句出现句末标点时才返回。
 * 用于在模型继续输出后续内容（或仍在流式生成）时就让回答语音尽早开始；
 * 不会返回半句，也不会在流结束时替代完整提取逻辑。
 */
export function extractNavigationAskCompletedSentence(
  raw: string,
  maxChars: number = navigationAskAnswerMaxChars,
): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const limit = Math.max(8, Math.floor(maxChars));
  const text = normalizeNavigationAskAnswerText(raw);
  if (!text) {
    return null;
  }
  const sentence = takeFirstSentence(text, { requireTerminator: true });
  if (!sentence) {
    return null;
  }
  return sentence.length <= limit ? sentence : truncateNavigationAskSentence(sentence, limit);
}

function normalizeNavigationAskAnswerText(raw: string): string {
  let text = raw.replace(/\r\n?/g, '\n');

  // 卡片/代码块整段丢弃（```ui ... ```），追问标记及其后内容丢弃。
  text = text.replace(/```[\s\S]*?(?:```|$)/g, ' ');
  text = text.replace(/\[\[followups\]\][\s\S]*$/i, ' ');
  // Markdown 链接只保留文字；引用编号去掉（[1]、[^1]、【1】）。
  text = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1');
  text = text.replace(/\[\^?\d+\]/g, '');
  text = text.replace(/【\s*\d+\s*】/g, '');
  // 标题行、列表符、引用符与强调标记。
  text = text.replace(/^\s{0,3}#{1,6}\s+.*$/gm, ' ');
  text = text.replace(/^\s{0,3}(?:[-*+•]|\d+[.)、])\s+/gm, ' ');
  text = text.replace(/^\s{0,3}>\s?/gm, ' ');
  text = text.replace(/[*_`~]+/g, '');
  return text.replace(/\s+/g, ' ').trim();
}

function takeFirstSentence(
  text: string,
  options: { requireTerminator?: boolean } = {},
): string | null {
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '。' || char === '！' || char === '？' || char === '!' || char === '?') {
      return text.slice(0, index + 1).trim();
    }
    if (char === '.') {
      const previous = index > 0 ? text[index - 1] : '';
      const next = index + 1 < text.length ? text[index + 1] : '';
      const isDecimal = /\d/.test(previous) && /\d/.test(next);
      const before = text.slice(0, index).trimEnd();
      const isAbbreviation = /(?:^|\s)(?:mr|mrs|ms|dr|st|vs|etc|e\.g|i\.e)$/i.test(before);
      const endsClause = next === '' || /\s/.test(next) || /["'”’)\]]/.test(next);
      if (!isDecimal && !isAbbreviation && endsClause) {
        return text.slice(0, index + 1).trim();
      }
    }
  }
  return options.requireTerminator ? null : text.trim();
}

function truncateNavigationAskSentence(sentence: string, limit: number): string {
  const budget = Math.max(1, limit - 1);
  let cut = budget;
  const minimumCut = Math.max(1, Math.floor(limit * 0.6));
  for (let index = budget; index >= minimumCut; index -= 1) {
    const char = sentence[index - 1];
    if (
      char === '；' ||
      char === ';' ||
      char === '，' ||
      char === ',' ||
      char === '、' ||
      char === '：' ||
      char === ':' ||
      char === ' '
    ) {
      cut = index;
      break;
    }
  }
  let truncated = sentence.slice(0, cut).trimEnd();
  truncated = truncated.replace(/[，,；;、：:\s]+$/u, '');
  if (!truncated) {
    truncated = sentence.slice(0, budget).trimEnd();
  }
  return `${truncated}…`;
}

// ---------------------------------------------------------------------------
// 错误码 → 本地文案 + 兜底链接
// ---------------------------------------------------------------------------

export type NavigationAskFailureCode =
  | 'unsupported'
  | 'insecure'
  | 'permission_denied'
  | 'device_unavailable'
  | 'capture_failed'
  | 'key_missing'
  | 'model_key_missing'
  | 'invalid_key'
  | 'login_required'
  | 'rate_limited'
  | 'too_short'
  | 'empty'
  | 'too_long'
  | 'invalid_audio'
  | 'network'
  | 'timeout'
  | 'answer_empty'
  | 'failed';

export function navigationAskFailureMessageKey(code: NavigationAskFailureCode): CommonMessageKey {
  switch (code) {
    case 'unsupported':
      return 'navigationAsk.error.unsupported';
    case 'insecure':
      return 'navigationAsk.error.insecure';
    case 'permission_denied':
      return 'navigationAsk.error.denied';
    case 'device_unavailable':
      return 'navigationAsk.error.deviceUnavailable';
    case 'capture_failed':
      return 'navigationAsk.error.micFailed';
    case 'key_missing':
      return 'navigationAsk.error.keyMissing';
    case 'model_key_missing':
      return 'navigationAsk.error.noModelKey';
    case 'invalid_key':
      return 'navigationAsk.error.invalidKey';
    case 'login_required':
      return 'navigationAsk.error.loginRequired';
    case 'rate_limited':
      return 'navigationAsk.error.busy';
    case 'too_short':
      return 'navigationAsk.error.tooShort';
    case 'empty':
      return 'navigationAsk.error.empty';
    case 'too_long':
      return 'navigationAsk.error.tooLong';
    case 'invalid_audio':
      return 'navigationAsk.error.failed';
    case 'network':
      return 'navigationAsk.error.network';
    case 'timeout':
      return 'navigationAsk.error.timeout';
    case 'answer_empty':
      return 'navigationAsk.error.emptyAnswer';
    case 'failed':
    default:
      return 'navigationAsk.error.failed';
  }
}

/**
 * 兜底链接：所有错误都给「打开完整问一问」；Key 问题额外给「去设置」；
 * 未登录额外给「去登录」。问题存在时 `/ask?q=` 会带上转写出的问题。
 */
export function buildNavigationAskFailureActions(
  code: NavigationAskFailureCode,
  question: string,
  t: NavigationAskTranslate,
  onOpenFullAsk?: (question: string) => void,
): NavigationAskFallbackAction[] {
  const cleanQuestion = normalizeNavigationAskQuestion(question);
  const openAsk: NavigationAskFallbackAction = {
    kind: 'openAsk',
    href: buildNavigationAskAskHref(cleanQuestion),
    label: t('navigationAsk.action.openAsk'),
    ...(onOpenFullAsk ? { onClick: () => onOpenFullAsk(cleanQuestion) } : {}),
  };
  const openSettings: NavigationAskFallbackAction = {
    kind: 'openSettings',
    href: buildNavigationAskSettingsHref(),
    label: t('navigationAsk.action.openSettings'),
  };
  const login: NavigationAskFallbackAction = {
    kind: 'login',
    href: buildNavigationAskLoginHref(),
    label: t('navigationAsk.action.login'),
  };

  switch (code) {
    case 'key_missing':
    case 'model_key_missing':
    case 'invalid_key':
      return [openSettings, openAsk];
    case 'login_required':
      return [login, openAsk];
    default:
      return [openAsk];
  }
}

export function buildNavigationAskFailure(
  code: NavigationAskFailureCode,
  question: string,
  t: NavigationAskTranslate,
  onOpenFullAsk?: (question: string) => void,
): { message: string; actions: NavigationAskFallbackAction[] } {
  return {
    message: t(navigationAskFailureMessageKey(code)),
    actions: buildNavigationAskFailureActions(code, question, t, onOpenFullAsk),
  };
}

/** 语音转写/录音错误 → 本地错误码。 */
export function mapNavigationAskVoiceError(error: unknown): NavigationAskFailureCode {
  if (error instanceof AssistantVoiceError) {
    switch (error.code) {
      case 'unsupported':
        return 'unsupported';
      case 'insecure_context':
        return 'insecure';
      case 'permission_denied':
        return 'permission_denied';
      case 'device_unavailable':
        return 'device_unavailable';
      case 'capture_failed':
        return 'capture_failed';
      case 'voice_key_missing':
        return 'key_missing';
      case 'invalid_key':
        return 'invalid_key';
      case 'login_required':
        return 'login_required';
      case 'empty_transcript':
        return 'empty';
      case 'invalid_audio':
        return 'invalid_audio';
      case 'rate_limited':
        return 'rate_limited';
      case 'audio_too_large':
        return 'too_long';
      case 'timeout':
        return 'timeout';
      case 'network_error':
        return 'network';
      default:
        return 'failed';
    }
  }
  const name = error instanceof Error ? error.name : '';
  if (name === 'TimeoutError') {
    return 'timeout';
  }
  const message = error instanceof Error ? error.message : '';
  if (/timeout|timed out|超时/i.test(message)) {
    return 'timeout';
  }
  if (/fetch|network|failed to fetch|load failed|econn|socket|networkerror/i.test(message)) {
    return 'network';
  }
  return 'failed';
}

/** `/api/assistant/chat` 非 2xx 响应（JSON error code）→ 本地错误码。 */
export function mapNavigationAskChatHttpError(
  status: number,
  code: string | undefined,
): NavigationAskFailureCode {
  switch (code) {
    case 'missing_key':
      return 'model_key_missing';
    case 'login_required':
      return 'login_required';
    case 'rate_limited':
      return 'rate_limited';
    case 'invalid_key':
      return 'invalid_key';
    case 'invalid_request':
    case 'too_large':
      return 'failed';
    default:
      break;
  }
  if (status === 401 || status === 403) {
    return 'login_required';
  }
  if (status === 429) {
    return 'rate_limited';
  }
  if (status === 408 || status === 504) {
    return 'timeout';
  }
  return 'failed';
}

/** SSE `error` 事件（code 为 providerError.kind 或 'unknown'）→ 本地错误码。 */
export function mapNavigationAskStreamError(code: string | undefined): NavigationAskFailureCode {
  switch (code) {
    case 'auth':
      return 'invalid_key';
    case 'rate_limit':
      return 'rate_limited';
    case 'timeout':
      return 'timeout';
    default:
      return 'failed';
  }
}

/** fetch/流读取抛出的异常（AbortError 由调用方先行处理）→ 本地错误码。 */
export function mapNavigationAskChatException(error: unknown): NavigationAskFailureCode {
  const name = error instanceof Error ? error.name : '';
  if (name === 'TimeoutError') {
    return 'timeout';
  }
  const message = error instanceof Error ? error.message : '';
  if (/timeout|timed out|超时/i.test(message)) {
    return 'timeout';
  }
  if (
    name === 'TypeError' ||
    /fetch|network|failed to fetch|load failed|econn|socket|networkerror/i.test(message)
  ) {
    return 'network';
  }
  return 'failed';
}
