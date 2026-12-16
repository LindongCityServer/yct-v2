import { timingSafeEqual } from 'node:crypto';
import type { NextRequest } from 'next/server';
import { readRuntimeConfig } from './runtime-config';

/** 应急吊销请求头；仅在 ldpass 不可达、管理员会话无法复核时使用。 */
export const adminEmergencyTokenHeaderName = 'x-yct-admin-emergency-token';

/**
 * 判断请求是否携带有效的应急吊销令牌。
 *
 * 应急令牌只授权「吊销本地会话」这一个接口，不授予其他后台权限；
 * 未配置 `YCT_ADMIN_EMERGENCY_TOKEN` 时始终返回 false。
 */
export function isAdminEmergencyRequest(request: NextRequest): boolean {
  const expectedToken = readRuntimeConfig().adminEmergencyToken;
  if (!expectedToken) {
    return false;
  }

  const providedToken = request.headers.get(adminEmergencyTokenHeaderName)?.trim();
  if (!providedToken) {
    return false;
  }

  return safeEqual(providedToken, expectedToken);
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}
