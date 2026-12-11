import type { NextRequest } from 'next/server';
import { normalizePlayerKey, readPlayerLocationSnapshot } from '../player-location-store';
import { findYctUserLinkByLdpassUserId } from '../yct-user-link-store';
import { readYctServerSession } from '../yct-server-session-store';
import {
  resolveYctSessionCookie,
  yctEmbedSessionCookieName,
  yctSessionCookieName,
} from '../yct-session';
import type { QqAccountContext } from './qq-account-context';

export interface CurrentPlayerLocation {
  playerName: string;
  x: number;
  z: number;
  observedAt: string;
  lastSeenAt: string;
}

/** 把当前账号位置写进系统提示词；不依赖用户是否命中某个检索句式。 */
export function buildCurrentLocationPrompt(
  currentLocation: CurrentPlayerLocation | undefined,
  options: { fuzzy?: boolean } = {},
): string {
  if (!currentLocation) {
    return '';
  }
  if (options.fuzzy) {
    return [
      '当前账号最后记录位置已在群聊里做模糊化处理',
      `最后更新：${currentLocation.lastSeenAt}`,
      '这是提问者本人的最后记录位置，不是实时定位；只在用户询问当前位置、附近地点或路线起点时使用。回答不要出现 X/Z 坐标、精确距离或可反推坐标的细节，只用“在某某附近”这类表述。',
    ].join('；');
  }
  return [
    `当前账号最后记录位置：${currentLocation.playerName}`,
    `X ${currentLocation.x}，Z ${currentLocation.z}`,
    `最后更新：${currentLocation.lastSeenAt}`,
    '这是服务器记录的最后位置，不是实时定位；只在用户询问当前位置、附近地点或路线起点时使用，不要主动复述坐标。',
  ].join('；');
}

/**
 * 读取当前登录账号绑定的服务器账号，以及它在玩家位置快照里的最后记录位置。
 * 只用于当前账号本人：未登录、未验证服务器账号或没有位置记录时返回 undefined。
 */
export async function resolveCurrentPlayerLocation(
  request: NextRequest,
  accountContext?: QqAccountContext,
): Promise<CurrentPlayerLocation | undefined> {
  const serverAccountName = await resolveVerifiedServerAccount(request, accountContext);
  if (!serverAccountName) {
    return undefined;
  }

  const snapshot = await readPlayerLocationSnapshot().catch(() => undefined);
  if (!snapshot || snapshot.locations.length === 0) {
    return undefined;
  }

  const playerKey = normalizePlayerKey(serverAccountName);
  const record = snapshot.locations.find((item) => item.playerKey === playerKey);
  if (!record) {
    return undefined;
  }

  return {
    playerName: record.playerName,
    x: record.x,
    z: record.z,
    observedAt: record.observedAt,
    lastSeenAt: record.lastSeenAt,
  };
}

export async function resolveVerifiedServerAccount(
  request: NextRequest,
  accountContext?: QqAccountContext,
): Promise<string | undefined> {
  if (accountContext) {
    // QQ 绑定反查已经带回服务器账号快照时以它为准，避免要求用户再登录一次雨城通网页；
    // 快照明确说未验证时也不再回退到可能过期的 YctUserLink。
    if (typeof accountContext.serverAccountVerified === 'boolean') {
      return accountContext.serverAccountVerified && accountContext.serverAccountName
        ? accountContext.serverAccountName
        : undefined;
    }
    try {
      const link = await findYctUserLinkByLdpassUserId(accountContext.ldpassUserId);
      const serverAccountName = link?.serverAccountNameSnapshot?.trim();
      if (link?.serverAccountVerifiedSnapshot && serverAccountName) {
        return serverAccountName;
      }
      return undefined;
    } catch {
      return undefined;
    }
  }

  try {
    const { sessionId } = resolveYctSessionCookie({
      standardSessionId: request.cookies.get(yctSessionCookieName)?.value,
      embeddedSessionId: request.cookies.get(yctEmbedSessionCookieName)?.value,
    });
    const serverSession = await readYctServerSession(sessionId);
    const user = serverSession?.ldpassSession?.user;
    const serverAccountName = user?.serverAccountName?.trim();
    if (!user?.serverAccountVerified || !serverAccountName) {
      return undefined;
    }
    return serverAccountName;
  } catch {
    return undefined;
  }
}
