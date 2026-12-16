import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { checkInternalRequestReplay, type ReplayGuardFailureReason } from './request-replay-guard';
import { readRuntimeConfig } from './runtime-config';

export const rideGatewayTimestampHeader = 'x-yct-ride-gateway-timestamp';
export const rideGatewayNonceHeader = 'x-yct-ride-gateway-nonce';

export function authorizeRideGatewayRequest(
  request: NextRequest,
  bodyToken?: string,
  bodyReplay?: { timestamp?: string; nonce?: string },
): NextResponse | null {
  const config = readRuntimeConfig();
  const expectedToken = config.rideGatewayToken;
  if (!expectedToken) {
    return NextResponse.json(
      {
        error: 'ride_gateway_not_configured',
        message: '未配置 YCT_RIDE_GATEWAY_TOKEN，乘车设备网关未开放。',
      },
      { status: 503 },
    );
  }

  const providedToken =
    request.headers.get('x-yct-ride-gateway-token')?.trim() ?? bodyToken?.trim();
  if (!providedToken || !safeEqual(providedToken, expectedToken)) {
    return NextResponse.json(
      {
        error: 'unauthorized_ride_gateway',
        message: '乘车设备网关令牌无效。',
      },
      { status: 401 },
    );
  }

  // 设备固件升级需要窗口期：未升级的设备只带令牌，可临时用该开关放行。
  if (config.rideGatewayAllowLegacyToken) {
    return null;
  }

  const replay = checkInternalRequestReplay({
    scope: 'ride-gateway',
    // 不能设置 Header 的桥接程序把令牌放在正文里，时间戳与 nonce 也允许走正文。
    timestamp:
      request.headers.get(rideGatewayTimestampHeader) ?? bodyReplay?.timestamp ?? undefined,
    nonce: request.headers.get(rideGatewayNonceHeader) ?? bodyReplay?.nonce ?? undefined,
  });
  if (!replay.ok) {
    return NextResponse.json(
      {
        error: 'ride_gateway_replay_protection_required',
        message: replayFailureMessage(replay.reason),
        reason: replay.reason,
      },
      { status: 401 },
    );
  }

  return null;
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

function replayFailureMessage(reason: ReplayGuardFailureReason): string {
  switch (reason) {
    case 'missing_timestamp':
      return '乘车设备请求缺少时间戳。';
    case 'invalid_timestamp':
      return '乘车设备请求时间戳格式无效。';
    case 'timestamp_out_of_window':
      return '乘车设备请求时间戳超出允许窗口。';
    case 'missing_nonce':
      return '乘车设备请求缺少 nonce。';
    case 'invalid_nonce':
      return '乘车设备请求 nonce 无效。';
    case 'nonce_replayed':
      return '乘车设备请求 nonce 已被使用。';
  }
}
