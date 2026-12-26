/**
 * 「问一问」SSE 客户端。
 *
 * 复用网页端同一套接口（POST /api/assistant/chat），因此检索、工具调用、
 * 提示词和引用编号都与站内问一问保持一致；QQ 机器人只负责把最终文本发出去。
 */

import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createAccountContextToken } from './account-context.mjs';

/**
 * 生成机器人 → 网页端接口的共享签名头。
 *
 * 网页版问一问的大模型回答只允许登录用户，机器人没有浏览器登录态，必须用
 * 机器人 / 网页端共享的 HMAC secret（QQ_BOT_MATERIAL_SECRET ↔ YCT_QQ_MATERIAL_SECRET）
 * 证明请求来自机器人进程。签名格式与物料接口一致：
 * `x-yct-bot-signature: <unix秒>.<nonce>.<hex(HMAC-SHA256(secret, "<unix秒>.<nonce>.<sha256(body)>"))>`。
 * 每次请求生成新的 nonce，网页端据此在时间窗内拒绝重放。
 */
export function createQqBotRequestSignature({ secret, body, timestampSeconds, nonce } = {}) {
  const normalizedSecret = typeof secret === 'string' ? secret.trim() : '';
  if (!normalizedSecret || typeof body !== 'string') {
    return '';
  }
  const timestamp = timestampSeconds ?? Math.floor(Date.now() / 1000);
  const requestNonce =
    typeof nonce === 'string' && nonce.trim() ? nonce.trim() : randomBytes(16).toString('hex');
  const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex');
  const signature = createHmac('sha256', normalizedSecret)
    .update(`${timestamp}.${requestNonce}.${bodyHash}`, 'utf8')
    .digest('hex');
  return `${timestamp}.${requestNonce}.${signature}`;
}

/**
 * 兜底清理模型当成正文吐出的工具调用标记（DSML、`<||...||>` 等）。
 *
 * 网页端服务已经在 SSE 里做了流式过滤和每轮末清洗，但机器人可能连到还没升级的
 * 网页端；而且模型输出全角竖线 `｜`、带空格的变体时更容易漏。这里按行再做一次
 * 纯文本清洗，保证发到 QQ 的消息里不会出现 `<｜｜DSML｜｜ calls>` 这类残片。
 */
export function stripAssistantToolSyntax(value) {
  if (!value) {
    return '';
  }
  const kept = [];
  for (const line of String(value).replace(/\r\n?/g, '\n').split('\n')) {
    if (!line.trim()) {
      kept.push('');
      continue;
    }
    const normalized = line.replace(/[｜‖]/g, '|');
    const hasToolSyntax =
      /DSML/i.test(normalized) ||
      /<\s*\/?\s*\|/.test(normalized) ||
      (/\|/.test(normalized) && /\b(?:calls|invoke|parameter)\b/i.test(normalized)) ||
      /(?:<{4,}|>{4,}|={5,})/.test(normalized);
    if (hasToolSyntax) {
      const remainder = line.replace(/<\s*\/?\s*[|｜‖][^>\n]*>/g, '').trimEnd();
      if (isReadableRemainder(remainder)) {
        kept.push(remainder);
      }
      continue;
    }
    kept.push(line.replace(/<\s*\/?\s*[|｜‖][^>\n]*>/g, '').trimEnd());
  }
  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function isReadableRemainder(value) {
  const trimmed = value.trim();
  if (!trimmed || /^[<>{}=/\\|｜‖\s]+$/.test(trimmed)) {
    return false;
  }
  if (/\b(?:dsml|calls|invoke|parameter)\b/i.test(trimmed.replace(/[｜‖]/g, '|'))) {
    return false;
  }
  if (/[\u4e00-\u9fff]/.test(trimmed)) {
    return true;
  }
  return /[a-z]{2,}[\s,.;:-]+[a-z]{2,}/i.test(trimmed);
}

export class AssistantError extends Error {
  constructor(message, { status = 0, code = '' } = {}) {
    super(message);
    this.name = 'AssistantError';
    this.status = status;
    this.code = code;
  }
}

/**
 * 解析 SSE 流。事件块之间以空行分隔，data 可能跨多行；
 * 这里不假设固定分块边界，缓冲区只在完整事件处消费。
 */
export function createSseParser(onEvent) {
  let buffer = '';

  const consume = () => {
    while (true) {
      const match = /\r?\n\r?\n/.exec(buffer);
      if (!match) {
        return;
      }
      const block = buffer.slice(0, match.index);
      buffer = buffer.slice(match.index + match[0].length);
      parseBlock(block, onEvent);
    }
  };

  return {
    push(chunk) {
      buffer += chunk;
      consume();
    },
    flush() {
      // 最后一段如果没有以空行结尾，也按一个事件处理。
      const block = buffer;
      buffer = '';
      if (block.trim()) {
        parseBlock(block, onEvent);
      }
    },
  };
}

function parseBlock(block, onEvent) {
  let event = 'message';
  const dataLines = [];
  for (const line of block.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) {
      continue;
    }
    const colon = line.indexOf(':');
    const field = colon >= 0 ? line.slice(0, colon) : line;
    let value = colon >= 0 ? line.slice(colon + 1) : '';
    if (value.startsWith(' ')) {
      value = value.slice(1);
    }
    if (field === 'event') {
      event = value;
    } else if (field === 'data') {
      dataLines.push(value);
    }
  }
  if (dataLines.length === 0) {
    return;
  }
  const raw = dataLines.join('\n');
  let data = raw;
  try {
    data = JSON.parse(raw);
  } catch {
    // 非 JSON 的 data 原样交给调用方，避免整条流因为一个坏事件中断。
  }
  onEvent?.(event, data);
}

async function readSse(body, onEvent) {
  if (!body?.getReader) {
    throw new AssistantError('问一问返回的响应不是流式内容。');
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = createSseParser(onEvent);
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    parser.push(decoder.decode(value, { stream: true }));
  }
  parser.push(decoder.decode());
  parser.flush();
}

/**
 * 请求一次完整回答，内部消费整个 SSE 流后返回最终文本和引用。
 * 失败时抛 AssistantError，message 可以直接回给 QQ 用户。
 */
export async function askAssistant({
  baseUrl,
  apiKey,
  providerId,
  model,
  locale,
  channel,
  capabilities,
  messages,
  accountContext,
  accountContextSecret,
  botSecret,
  timeoutMs = 120_000,
  fetchImpl = fetch,
  logger,
  onDelta,
}) {
  const startedAt = Date.now();
  let firstDeltaAt = 0;
  // 片段回调只负责通知，出错不能把整条流打断。
  const emitDelta = (payload) => {
    if (typeof onDelta !== 'function') {
      return;
    }
    try {
      onDelta(payload);
    } catch (error) {
      logger?.warn('处理流式片段失败：', error);
    }
  };
  const endpoint = `${baseUrl.replace(/\/+$/, '')}/api/assistant/chat`;
  const contextToken = createAccountContextToken({
    ldpassUserId: accountContext?.ldpassUserId,
    openId: accountContext?.openId,
    scope: accountContext?.scope,
    groupOpenId: accountContext?.groupOpenId,
    serverAccountName: accountContext?.serverAccountName,
    serverAccountVerified: accountContext?.serverAccountVerified,
    secret: accountContextSecret,
  });
  const requestBody = JSON.stringify({
    providerId,
    model,
    locale,
    channel,
    messages,
    ...(capabilities ? { capabilities } : {}),
  });
  const botSignature = createQqBotRequestSignature({ secret: botSecret, body: requestBody });
  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        'x-yct-provider-key': apiKey,
        ...(contextToken ? { 'x-yct-qq-account-context': contextToken } : {}),
        ...(botSignature ? { 'x-yct-bot-signature': botSignature } : {}),
      },
      body: requestBody,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw toNetworkError(error, endpoint);
  }

  if (!response.ok) {
    const payload = await readJsonSafely(response);
    const message = payload?.error?.message ?? `问一问接口返回 HTTP ${response.status}。`;
    throw new AssistantError(message, {
      status: response.status,
      code: typeof payload?.error?.code === 'string' ? payload.error.code : '',
    });
  }

  const result = {
    text: '',
    references: [],
    followups: [],
    error: '',
    reasonCode: '',
    action: null,
  };
  // 预检要求绑定账号时不要先流式发出提示文本：机器人会改成发一键绑定链接。
  let deferStream = false;
  try {
    await readSse(response.body, (event, data) => {
      switch (event) {
        case 'meta':
          if (Array.isArray(data?.references)) {
            result.references = data.references;
          }
          if (typeof data?.routing?.reasonCode === 'string') {
            result.reasonCode = data.routing.reasonCode;
          }
          if (data?.action && typeof data.action.type === 'string') {
            result.action = data.action;
            deferStream = true;
          }
          break;
        case 'delta':
          if (typeof data?.text === 'string') {
            if (!firstDeltaAt && data.text) {
              firstDeltaAt = Date.now();
            }
            result.text += data.text;
            if (!deferStream) {
              emitDelta({ text: stripAssistantToolSyntax(result.text) });
            }
          }
          break;
        case 'reset':
          result.text = '';
          firstDeltaAt = 0;
          emitDelta({ text: '', reset: true });
          break;
        case 'references':
          if (Array.isArray(data?.references)) {
            result.references = data.references;
          }
          break;
        case 'followups':
          if (Array.isArray(data?.items)) {
            result.followups = data.items.filter((item) => typeof item === 'string');
          }
          break;
        case 'error':
          result.error = typeof data?.message === 'string' ? data.message : '问一问暂时不可用。';
          break;
        case 'done':
          break;
        default:
          break;
      }
    });
  } catch (error) {
    if (isTimeout(error)) {
      throw new AssistantError('问一问回答超时了，请稍后再试。', { code: 'timeout' });
    }
    throw new AssistantError('读取问一问回答时中断了，请稍后再试。', { code: 'stream' });
  }

  if (result.text) {
    result.text = stripAssistantToolSyntax(result.text);
  }
  if (!result.error && !result.text.trim()) {
    result.error = '问一问没有返回可读内容，请换个问法再试。';
  }
  logger?.debug(
    `问一问回答完成：${result.text.length} 字，引用 ${result.references.length} 条，` +
      `首字 ${firstDeltaAt ? firstDeltaAt - startedAt : 0}ms，用时 ${Date.now() - startedAt}ms。`,
  );
  return result;
}

function toNetworkError(error, endpoint) {
  if (isTimeout(error)) {
    return new AssistantError('问一问回答超时了，请稍后再试。', { code: 'timeout' });
  }
  const detail = error?.cause?.code ?? error?.code ?? error?.message ?? '未知错误';
  return new AssistantError(
    `连不上问一问服务（${endpoint}，${detail}）。请确认网页服务已启动，或检查 YCT_BASE_URL。`,
    { code: 'network' },
  );
}

function isTimeout(error) {
  return error?.name === 'TimeoutError' || error?.code === 'ETIMEDOUT';
}

async function readJsonSafely(response) {
  try {
    return JSON.parse(await response.text());
  } catch {
    return null;
  }
}
