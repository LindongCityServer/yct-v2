import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { checkInternalRequestReplay, type ReplayGuardFailureReason } from './request-replay-guard';
import { readRuntimeConfig } from './runtime-config';

export const internalTaskTimestampHeader = 'x-yct-task-timestamp';
export const internalTaskNonceHeader = 'x-yct-task-nonce';

/** 请求体 `now` 允许相对服务端时间回拨的最大幅度。 */
export const internalTaskNowBackdateSeconds = 60;

export function authorizeInternalTaskRequest(
  request: NextRequest,
  taskLabel = '内部任务',
): NextResponse | null {
  const config = readRuntimeConfig();
  if (!config.internalTaskToken) {
    return NextResponse.json(
      {
        error: 'internal_task_token_not_configured',
        message: `未配置 YCT_INTERNAL_TASK_TOKEN，${taskLabel}未开放。`,
      },
      { status: 503 },
    );
  }

  const providedToken = readProvidedInternalTaskToken(request);
  if (!providedToken || !safeEqual(providedToken, config.internalTaskToken)) {
    return NextResponse.json(
      {
        error: 'unauthorized_internal_task',
        message: '内部任务令牌无效。',
      },
      { status: 401 },
    );
  }

  const replay = checkInternalRequestReplay({
    scope: 'internal-task',
    timestamp: request.headers.get(internalTaskTimestampHeader) ?? undefined,
    nonce: request.headers.get(internalTaskNonceHeader) ?? undefined,
  });
  if (!replay.ok) {
    return NextResponse.json(
      {
        error: 'internal_task_replay_protection_required',
        message: replayFailureMessage(replay.reason),
        reason: replay.reason,
      },
      { status: 401 },
    );
  }

  return null;
}

/**
 * 读取并限制请求体里的 `now`。
 *
 * 允许用于补跑近期任务，但最多只能回拨 60 秒、也不能指向未来，
 * 避免通过回拨时间轴重复触发结算或跳过窗口。非法值直接忽略。
 */
export function readInternalTaskNow(source: unknown, serverNow = new Date()): string | undefined {
  const rawValue = readInternalTaskString(source, 'now');
  if (!rawValue) {
    return undefined;
  }

  const requested = Date.parse(rawValue);
  if (!Number.isFinite(requested)) {
    return undefined;
  }

  const earliest = serverNow.getTime() - internalTaskNowBackdateSeconds * 1000;
  return new Date(Math.min(Math.max(requested, earliest), serverNow.getTime())).toISOString();
}

export async function readInternalTaskJsonBody(request: NextRequest): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    return {};
  }
}

export function readInternalTaskLimit(
  source: unknown,
  key = 'limit',
  max = 100,
): number | undefined {
  const rawValue = readInternalTaskValue(source, key);
  const limit = Number(rawValue);
  return Number.isFinite(limit) && limit > 0 ? Math.min(Math.floor(limit), max) : undefined;
}

export function readInternalTaskString(source: unknown, key: string): string | undefined {
  const rawValue = readInternalTaskValue(source, key);
  return typeof rawValue === 'string' && rawValue.trim() ? rawValue.trim() : undefined;
}

export function readInternalTaskBoolean(source: unknown, key: string): boolean | undefined {
  const rawValue = readInternalTaskValue(source, key);
  if (typeof rawValue === 'boolean') {
    return rawValue;
  }

  if (typeof rawValue !== 'string') {
    return undefined;
  }

  const normalized = rawValue.trim().toLowerCase();
  if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') {
    return true;
  }
  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
    return false;
  }

  return undefined;
}

function readProvidedInternalTaskToken(request: NextRequest): string | undefined {
  const authorization = request.headers.get('authorization')?.trim();
  if (authorization) {
    const match = /^Bearer\s+(.+)$/iu.exec(authorization);
    if (match?.[1]?.trim()) {
      return match[1].trim();
    }
  }

  return request.headers.get('x-yct-task-token')?.trim() || undefined;
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function replayFailureMessage(reason: ReplayGuardFailureReason): string {
  switch (reason) {
    case 'missing_timestamp':
      return '内部任务请求缺少时间戳。';
    case 'invalid_timestamp':
      return '内部任务请求时间戳格式无效。';
    case 'timestamp_out_of_window':
      return '内部任务请求时间戳超出允许窗口。';
    case 'missing_nonce':
      return '内部任务请求缺少 nonce。';
    case 'invalid_nonce':
      return '内部任务请求 nonce 无效。';
    case 'nonce_replayed':
      return '内部任务请求 nonce 已被使用。';
  }
}

function readInternalTaskValue(source: unknown, key: string): unknown {
  if (source instanceof URLSearchParams) {
    return source.get(key) ?? undefined;
  }

  if (!source || typeof source !== 'object' || !(key in source)) {
    return undefined;
  }

  return (source as Record<string, unknown>)[key];
}
