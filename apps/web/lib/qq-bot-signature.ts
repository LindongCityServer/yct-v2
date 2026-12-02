import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/**
 * QQ 机器人 → 网页端接口的共享 HMAC 签名。
 *
 * 同一份实现同时用于：
 * - 物料渲染接口 `/api/qq-bot/materials/render`（`apps/web/lib/qq-bot-material.ts` 再导出旧名字）；
 * - 问一问聊天接口 `/api/assistant/chat`：网页版问一问的大模型回答只允许登录用户使用，
 *   机器人没有浏览器登录态，必须用这个签名证明自己来自机器人进程（而不是伪造 channel 的浏览器）。
 *
 * 签名格式：请求头 `x-yct-bot-signature: <unix秒>.<hex签名>`，
 * 签名 = HMAC-SHA256(secret, `<unix秒>.<sha256(原始请求体) hex>`)，时间窗 ±60 秒。
 */

export const QQ_BOT_SIGNATURE_HEADER = 'x-yct-bot-signature';
/** 签名时间窗：±60 秒。 */
export const QQ_BOT_SIGNATURE_TIME_WINDOW_SECONDS = 60;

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

function buildQqBotSigningPayload(timestampSeconds: number, body: string): string {
  const bodyHash = createHash('sha256').update(body, 'utf8').digest('hex');
  return `${timestampSeconds}.${bodyHash}`;
}

/** 生成 `x-yct-bot-signature` 头。机器人侧与校验脚本共用这一份实现，避免格式漂移。 */
export function createQqBotSignature(input: {
  secret: string;
  body: string;
  timestampSeconds?: number;
}): string {
  const timestampSeconds = input.timestampSeconds ?? Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', input.secret)
    .update(buildQqBotSigningPayload(timestampSeconds, input.body), 'utf8')
    .digest('hex');
  return `${timestampSeconds}.${signature}`;
}

export type QqBotSignatureFailure = 'malformed' | 'expired' | 'invalid';

/** 校验签名头：格式、时间窗（±60 秒）、HMAC 常量时间比较。 */
export function verifyQqBotSignature(input: {
  secret: string;
  signature: string | null | undefined;
  body: string;
  nowMs?: number;
}): { ok: true; timestampSeconds: number } | { ok: false; reason: QqBotSignatureFailure } {
  const header = input.signature?.trim() ?? '';
  if (!header || header.length > 256) {
    return { ok: false, reason: 'malformed' };
  }
  const separatorIndex = header.indexOf('.');
  if (separatorIndex <= 0 || separatorIndex !== header.lastIndexOf('.')) {
    return { ok: false, reason: 'malformed' };
  }
  const timestampText = header.slice(0, separatorIndex);
  const signatureText = header.slice(separatorIndex + 1);
  if (!/^\d{1,12}$/u.test(timestampText) || !/^[0-9a-fA-F]{64}$/u.test(signatureText)) {
    return { ok: false, reason: 'malformed' };
  }
  const timestampSeconds = Number(timestampText);
  const nowSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > QQ_BOT_SIGNATURE_TIME_WINDOW_SECONDS) {
    return { ok: false, reason: 'expired' };
  }
  const expected = createHmac('sha256', input.secret)
    .update(buildQqBotSigningPayload(timestampSeconds, input.body), 'utf8')
    .digest();
  const actual = Buffer.from(signatureText, 'hex');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
    return { ok: false, reason: 'invalid' };
  }
  return { ok: true, timestampSeconds };
}
