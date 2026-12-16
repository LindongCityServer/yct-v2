'use client';

import { appPath } from './app-paths';
import type { AssistantProviderId } from './assistant/providers';

/**
 * 导航大模型 TTS 的浏览器侧入口：把导航/回答/提醒文本发给 `/api/assistant/tts`，
 * 拿回 `audio/wav` 字节后由调用方用 Web Audio 播放。
 *
 * - 访客自带模型 Key 时同时发送 `x-yct-provider-key` 与 `x-yct-provider-id`，匿名可用；
 * - 已登录且没有访客 Key 时由服务端回退站点默认语音 Key，站点默认 Key 不对匿名开放。
 */

export type AssistantTtsLanguage = 'zh' | 'yue' | 'en';
export type AssistantTtsGender = 'auto' | 'female' | 'male';
export type AssistantTtsErrorCode =
  | 'voice_key_missing'
  | 'invalid_key'
  | 'login_required'
  | 'rate_limited'
  | 'invalid_request'
  | 'too_large'
  | 'timeout'
  | 'network_error'
  | 'provider_error';

export class AssistantTtsError extends Error {
  code: AssistantTtsErrorCode;
  status?: number;

  constructor(code: AssistantTtsErrorCode, message: string, status?: number) {
    super(message);
    this.name = 'AssistantTtsError';
    this.code = code;
    this.status = status;
  }
}

export interface AssistantTtsOptions {
  text: string;
  providerId?: AssistantProviderId;
  apiKey?: string;
  gender?: AssistantTtsGender;
  language?: AssistantTtsLanguage;
  signal?: AbortSignal;
}

export async function synthesizeAssistantSpeech(
  options: AssistantTtsOptions,
): Promise<ArrayBuffer> {
  const text = options.text.trim();
  if (!text) {
    throw new AssistantTtsError('invalid_request', '没有可朗读的文本。');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'audio/wav',
  };
  const apiKey = options.apiKey?.trim();
  if (apiKey) {
    headers['x-yct-provider-key'] = apiKey;
    if (options.providerId) {
      headers['x-yct-provider-id'] = options.providerId;
    }
  }

  let response: Response;
  try {
    response = await fetch(appPath('/api/assistant/tts'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        text,
        ...(options.providerId ? { providerId: options.providerId } : {}),
        ...(options.gender ? { gender: options.gender } : {}),
        ...(options.language ? { language: options.language } : {}),
      }),
      cache: 'no-store',
      signal: options.signal,
    });
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }
    throw new AssistantTtsError('network_error', '无法连接语音合成服务，请稍后重试。');
  }

  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as {
      error?: { code?: unknown; message?: unknown };
    } | null;
    const message =
      typeof payload?.error?.message === 'string' && payload.error.message.trim()
        ? payload.error.message.trim()
        : '语音合成失败，请稍后重试。';
    throw new AssistantTtsError(
      normalizeTtsErrorCode(payload?.error?.code),
      message,
      response.status,
    );
  }

  let audio: ArrayBuffer;
  try {
    audio = await response.arrayBuffer();
  } catch (error) {
    if (options.signal?.aborted) {
      throw error;
    }
    throw new AssistantTtsError('network_error', '读取语音合成结果失败，请稍后重试。');
  }
  if (audio.byteLength === 0) {
    throw new AssistantTtsError('provider_error', '语音合成服务没有返回音频。');
  }
  return audio;
}

function normalizeTtsErrorCode(value: unknown): AssistantTtsErrorCode {
  switch (value) {
    case 'voice_key_missing':
    case 'invalid_key':
    case 'login_required':
    case 'rate_limited':
    case 'invalid_request':
    case 'too_large':
    case 'timeout':
    case 'network_error':
    case 'provider_error':
      return value;
    case 'missing_key':
      return 'voice_key_missing';
    case 'service_busy':
      return 'provider_error';
    default:
      return 'provider_error';
  }
}
