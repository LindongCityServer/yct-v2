import type { RideCodeSession } from '@yct/contracts';

export type RideAuthorizationSyncStatus =
  'Authorized' | 'Entered' | 'Captured' | 'Released' | 'Expired';

/**
 * 一条乘车授权同步事件（来自临东通 Webhook）。
 *
 * 除 `occurredAt` 外都可能被上游重放篡改，因此这里按阶段区分「可写字段」：
 * 只有 `Authorized` 阶段允许写入授权单号、票券、票价上限与授权有效期。
 */
export interface RideAuthorizationSyncInput {
  sessionId: string;
  authorizationId: string;
  actionLinkId?: string;
  passId: string;
  status: RideAuthorizationSyncStatus;
  maximumFareValue: string;
  capturedValue?: string | null;
  authorizationExpiresAt: string;
  occurredAt: string;
}

export type RideAuthorizationSyncPlan =
  | { applied: true; session: RideCodeSession }
  | {
      applied: false;
      reason: 'authorization_mismatch' | 'invalid_maximum_fare' | 'invalid_captured_value';
    };

const statusMap: Record<RideAuthorizationSyncStatus, RideCodeSession['status']> = {
  Authorized: 'authorized',
  Entered: 'entered',
  Captured: 'captured',
  Released: 'released',
  Expired: 'expired',
};

/**
 * 计算同步后的乘车会话。
 *
 * 关键约束（对应 issue #67）：
 * 1. 非 `Authorized` 阶段不允许改写授权单号、票券、票价上限与授权有效期；
 *    携带不同授权单号的后续事件直接丢弃，避免重放事件把会话指向另一笔授权。
 * 2. `Captured` 阶段的实收金额必须先通过票价上限校验，校验失败整条事件丢弃。
 * 3. `updatedAt` 一律使用服务器时间，不接受上游时间回写。
 */
export function planRideAuthorizationSync(
  session: RideCodeSession,
  input: RideAuthorizationSyncInput,
  nowMs: number = Date.now(),
): RideAuthorizationSyncPlan {
  const isAuthorizationStage = input.status === 'Authorized';
  if (!isAuthorizationStage && session.authorizationId) {
    if (session.authorizationId !== input.authorizationId) {
      return { applied: false, reason: 'authorization_mismatch' };
    }
  }

  let maximumFareValue = session.maximumFareValue;
  if (isAuthorizationStage) {
    if (!isPositiveDecimal(input.maximumFareValue)) {
      return { applied: false, reason: 'invalid_maximum_fare' };
    }
    maximumFareValue = input.maximumFareValue;
  }

  let fareValue = session.fareValue;
  if (
    input.status === 'Captured' &&
    input.capturedValue !== undefined &&
    input.capturedValue !== null
  ) {
    if (!isNonNegativeDecimal(input.capturedValue)) {
      return { applied: false, reason: 'invalid_captured_value' };
    }
    if (compareDecimalValues(input.capturedValue, maximumFareValue) > 0) {
      return { applied: false, reason: 'invalid_captured_value' };
    }
    fareValue = input.capturedValue;
  }

  const incomingStatus = statusMap[input.status];
  const next: RideCodeSession = {
    ...session,
    status: shouldKeepRideCodeSessionStatus(session.status, incomingStatus)
      ? session.status
      : incomingStatus,
    maximumFareValue,
    fareValue,
    capturedAt: input.status === 'Captured' ? input.occurredAt : session.capturedAt,
    releasedAt:
      input.status === 'Released' || input.status === 'Expired'
        ? input.occurredAt
        : session.releasedAt,
    updatedAt: new Date(nowMs).toISOString(),
  };

  if (isAuthorizationStage) {
    next.authorizationId = input.authorizationId;
    next.selectedPassId = input.passId;
    next.authorizationExpiresAt = input.authorizationExpiresAt;
    if (input.actionLinkId) {
      next.actionLinkId = input.actionLinkId;
    }
  } else if (!session.selectedPassId) {
    // 老会话缺失票券时允许后续事件补齐；已有票券不再接受改写。
    next.selectedPassId = input.passId;
  }

  return { applied: true, session: next };
}

function shouldKeepRideCodeSessionStatus(
  current: RideCodeSession['status'],
  incoming: RideCodeSession['status'],
): boolean {
  if (current === 'captured' || current === 'released' || current === 'expired') {
    return incoming !== current;
  }
  return current === 'entered' && incoming === 'authorized';
}

function isPositiveDecimal(value: string): boolean {
  return isNonNegativeDecimal(value) && !/^0+(?:\.0+)?$/.test(value.trim());
}

function isNonNegativeDecimal(value: string): boolean {
  return /^\d+(?:\.\d{1,6})?$/.test(value.trim());
}

/** 按百万分位换算成整数比较，避免浮点误差。 */
function compareDecimalValues(left: string, right: string): number {
  const scale = 1_000_000n;
  const toScaledInteger = (value: string): bigint => {
    const [integerPart = '0', fractionPart = ''] = value.trim().split('.', 2);
    return BigInt(integerPart) * scale + BigInt(`${fractionPart}000000`.slice(0, 6));
  };
  const difference = toScaledInteger(left) - toScaledInteger(right);
  return difference === 0n ? 0 : difference > 0n ? 1 : -1;
}
