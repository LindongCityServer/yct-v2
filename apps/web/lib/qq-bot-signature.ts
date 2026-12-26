import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * QQ 机器人 → 网页端接口的共享 HMAC 签名。
 *
 * 同一份实现同时用于：
 * - 物料渲染接口 `/api/qq-bot/materials/render`（`apps/web/lib/qq-bot-material.ts` 再导出旧名字）；
 * - 问一问聊天接口 `/api/assistant/chat`：网页版问一问的大模型回答只允许登录用户使用，
 *   机器人没有浏览器登录态，必须用这个签名证明自己来自机器人进程（而不是伪造 channel 的浏览器）。
 *
 * 签名格式：请求头 `x-yct-bot-signature: <unix秒>.<nonce>.<hex签名>`，
 * 签名 = HMAC-SHA256(secret, `<unix秒>.<nonce>.<sha256(原始请求体) hex>`)，时间窗 ±60 秒。
 *
 * nonce 由机器人端每次请求随机生成；服务端在时间窗内拒绝重复出现的 `<时间戳>.<nonce>`，
 * 使截获的合法请求无法在 60 秒内重复使用。
 */

export const QQ_BOT_SIGNATURE_HEADER = 'x-yct-bot-signature';
/** 签名时间窗：±60 秒。 */
export const QQ_BOT_SIGNATURE_TIME_WINDOW_SECONDS = 60;

/** nonce 只接受小写十六进制，长度 16-64 位，避免签名头被塞入任意字符。 */
const noncePattern = /^[0-9a-f]{16,64}$/u;

/**
 * 读取机器人共享 secret。
 *
 * 网页端优先读 `YCT_QQ_MATERIAL_SECRET`，兼容机器人同名的 `QQ_BOT_MATERIAL_SECRET`；
 * 未配置时返回 undefined（物料 / 机器人问一问都按未配置处理）。
 */
export function readQqBotSharedSecret(): string | undefined {
  const secret =
    process.env.YCT_QQ_MATERIAL_SECRET?.trim() || process.env.QQ_BOT_MATERIAL_SECRET?.trim();
  return secret || undefined;
}

function buildQqBotSigningPayload(timestampSeconds: number, nonce: string, body: string): string {
  const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex');
  return `${timestampSeconds}.${nonce}.${bodyHash}`;
}

/** 生成 `x-yct-bot-signature` 头。机器人侧与校验脚本共用这一份实现，避免格式漂移。 */
export function createQqBotSignature(input: {
  secret: string;
  body: string;
  timestampSeconds?: number;
  /** 仅测试需要固定 nonce；正常调用每次随机生成。 */
  nonce?: string;
}): string {
  const timestampSeconds = input.timestampSeconds ?? Math.floor(Date.now() / 1000);
  const nonce = input.nonce?.trim() || randomBytes(16).toString('hex');
  const signature = createHmac('sha256', input.secret)
    .update(buildQqBotSigningPayload(timestampSeconds, nonce, input.body), 'utf8')
    .digest('hex');
  return `${timestampSeconds}.${nonce}.${signature}`;
}

export type QqBotSignatureFailure = 'malformed' | 'expired' | 'invalid' | 'replayed';

/** 重放缓存：同一 `<时间戳>.<nonce>` 在时间窗内只允许成功一次。 */
export interface QqBotReplayGuard {
  consume(timestampSeconds: number, nonce: string, nowMs?: number): boolean;
}

/**
 * 进程内重放缓存。单机进程足够；多实例部署需要换成共享存储（Redis 等）。
 *
 * 记录在 `时间戳 + 时间窗 + 2s` 后过期，覆盖时钟偏差；条目数超过上限时先删过期项，
 * 再按插入顺序淘汰，避免异常流量把内存撑爆。
 */
export function createQqBotReplayGuard(
  options: { windowSeconds?: number; maxEntries?: number } = {},
): QqBotReplayGuard {
  const windowSeconds = options.windowSeconds ?? QQ_BOT_SIGNATURE_TIME_WINDOW_SECONDS;
  const maxEntries = options.maxEntries ?? 4096;
  const seen = new Map<string, number>();

  return {
    consume(timestampSeconds: number, nonce: string, nowMs: number = Date.now()): boolean {
      for (const [key, expiresAt] of seen) {
        if (expiresAt <= nowMs) {
          seen.delete(key);
        }
      }
      const key = `${timestampSeconds}.${nonce}`;
      if (seen.has(key)) {
        return false;
      }
      seen.set(key, (timestampSeconds + windowSeconds + 2) * 1000);
      while (seen.size > maxEntries) {
        const oldest = seen.keys().next().value;
        if (oldest === undefined) {
          break;
        }
        seen.delete(oldest);
      }
      return true;
    },
  };
}

/** 机器人接口共用的进程内重放缓存。 */
export const qqBotSignatureReplayGuard = createQqBotReplayGuard();

/** 校验签名头：格式、时间窗（±60 秒）、HMAC 常量时间比较，可选重放去重。 */
export function verifyQqBotSignature(input: {
  secret: string;
  signature: string | null | undefined;
  body: string;
  nowMs?: number;
  /** 传入后，同一时间戳 + nonce 的第二次请求返回 `replayed`。 */
  replayGuard?: QqBotReplayGuard;
}):
  | { ok: true; timestampSeconds: number; nonce: string }
  | { ok: false; reason: QqBotSignatureFailure } {
  const header = input.signature?.trim() ?? '';
  if (!header || header.length > 256) {
    return { ok: false, reason: 'malformed' };
  }
  const parts = header.split('.');
  if (parts.length !== 3) {
    return { ok: false, reason: 'malformed' };
  }
  const [timestampText, nonce, signatureText] = parts;
  if (
    !/^\d{1,12}$/u.test(timestampText) ||
    !noncePattern.test(nonce) ||
    !/^[0-9a-fA-F]{64}$/u.test(signatureText)
  ) {
    return { ok: false, reason: 'malformed' };
  }
  const timestampSeconds = Number(timestampText);
  const nowSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > QQ_BOT_SIGNATURE_TIME_WINDOW_SECONDS) {
    return { ok: false, reason: 'expired' };
  }
  const expected = createHmac('sha256', input.secret)
    .update(buildQqBotSigningPayload(timestampSeconds, nonce, input.body), 'utf8')
    .digest();
  const actual = Buffer.from(signatureText, 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return { ok: false, reason: 'invalid' };
  }
  if (input.replayGuard && !input.replayGuard.consume(timestampSeconds, nonce, input.nowMs)) {
    return { ok: false, reason: 'replayed' };
  }
  return { ok: true, timestampSeconds, nonce };
}
