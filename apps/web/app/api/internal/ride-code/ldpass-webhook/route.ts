import { createHmac, timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { publishDomainEvent } from '../../../../../lib/app-event-bus';
import {
  isLdpassWebhookTimestampFresh,
  rememberLdpassWebhookEventId,
} from '../../../../../lib/ldpass-webhook-guard';
import { findRideCodeSessionById } from '../../../../../lib/ride-code-session-store';
import { ensureRideCodeListenersRegistered } from '../../../../../lib/ride-code-workflow';
import { readRuntimeConfig } from '../../../../../lib/runtime-config';

const supportedEventTypes = new Set([
  'RideAuthorizationGranted',
  'RideAuthorizationEntered',
  'RideAuthorizationCaptured',
  'RideAuthorizationReleased',
]);

/** 请求体上限：任何合法 webhook 都远小于该值，超限直接拒绝，避免读入超大 body。 */
const maximumWebhookBodyBytes = 64 * 1024;

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const signingSecret = readRuntimeConfig().ldpassRideWebhookSecret;
  if (!signingSecret) {
    return NextResponse.json(
      {
        error: 'ride_webhook_not_configured',
        message: '未配置 LDPASS_RIDE_WEBHOOK_SECRET。',
      },
      { status: 503 },
    );
  }

  const declaredLength = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declaredLength) && declaredLength > maximumWebhookBodyBytes) {
    return NextResponse.json(
      { error: 'ldpass_webhook_payload_too_large', message: '临东通 Webhook 请求体过大。' },
      { status: 413 },
    );
  }

  const timestamp = request.headers.get('x-ldpass-timestamp')?.trim();
  const signature = request.headers.get('x-ldpass-signature')?.trim();
  const headerEventType = request.headers.get('x-ldpass-webhook-event')?.trim();
  const body = await request.text();
  if (Buffer.byteLength(body, 'utf8') > maximumWebhookBodyBytes) {
    return NextResponse.json(
      { error: 'ldpass_webhook_payload_too_large', message: '临东通 Webhook 请求体过大。' },
      { status: 413 },
    );
  }
  if (!timestamp || !signature || !headerEventType) {
    return NextResponse.json(
      {
        error: 'invalid_ldpass_webhook_signature',
        message: '临东通 Webhook 签名无效。',
      },
      { status: 401 },
    );
  }
  if (!verifyWebhookSignature({ timestamp, signature, body, signingSecret })) {
    return NextResponse.json(
      {
        error: 'invalid_ldpass_webhook_signature',
        message: '临东通 Webhook 签名无效。',
      },
      { status: 401 },
    );
  }
  // 时间窗必须在验签之后单独判断：签名有效但时间戳超出 ±300 秒的请求属于重放。
  if (!isLdpassWebhookTimestampFresh(timestamp)) {
    return NextResponse.json(
      {
        error: 'stale_ldpass_webhook_timestamp',
        message: '临东通 Webhook 时间戳超出允许的时间窗。',
      },
      { status: 401 },
    );
  }

  const parsed = parseWebhookBody(body, headerEventType);
  if (!parsed) {
    return NextResponse.json(
      {
        error: 'invalid_ldpass_webhook_payload',
        message: '临东通 Webhook 负载无效。',
      },
      { status: 400 },
    );
  }
  // 同一 eventId 在时间窗内只处理一次，防止合法请求被截获后反复重放。
  if (!rememberLdpassWebhookEventId(parsed.eventId)) {
    return NextResponse.json({ accepted: true, duplicate: true });
  }
  if (!supportedEventTypes.has(parsed.eventType)) {
    return NextResponse.json({ accepted: true, ignored: true });
  }

  const session = await findRideCodeSessionById(parsed.externalReferenceId);
  if (!session) {
    return NextResponse.json({ accepted: true, ignored: true });
  }

  const synchronization = buildSynchronizationPayload(parsed, session);
  if (!synchronization) {
    return NextResponse.json(
      {
        error: 'invalid_ldpass_ride_authorization',
        message: '临东通乘车授权事件缺少必要字段。',
      },
      { status: 400 },
    );
  }

  ensureRideCodeListenersRegistered();
  await publishDomainEvent({
    eventId: `ldpass_webhook_${parsed.eventId}`,
    type: 'RideCodeAuthorizationSynchronized',
    occurredAt: parsed.createdAt,
    actor: {
      type: 'adapter',
      id: 'ldpass-webhook',
    },
    payload: synchronization,
  });
  if (synchronization.status === 'Released' || synchronization.status === 'Expired') {
    await publishDomainEvent({
      eventId: `ldpass_release_${parsed.eventId}`,
      type: 'RideCodeAuthorizationReleased',
      occurredAt: parsed.createdAt,
      actor: {
        type: 'adapter',
        id: 'ldpass-webhook',
      },
      payload: {
        sessionId: synchronization.sessionId,
        authorizationId: synchronization.authorizationId,
        reason: parsed.reason ?? 'provider_released',
        releasedAt: parsed.createdAt,
      },
    });
  }

  return NextResponse.json({ accepted: true });
}

function verifyWebhookSignature(input: {
  timestamp: string;
  signature: string;
  body: string;
  signingSecret: string;
}): boolean {
  const providedSignature = input.signature.startsWith('v1=') ? input.signature.slice(3) : '';
  const expectedSignature = createHmac('sha256', input.signingSecret)
    .update(`${input.timestamp}\n${input.body}`)
    .digest('base64url');
  const providedBuffer = Buffer.from(providedSignature);
  const expectedBuffer = Buffer.from(expectedSignature);
  return (
    providedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(providedBuffer, expectedBuffer)
  );
}

function parseWebhookBody(
  body: string,
  headerEventType: string,
): {
  eventId: string;
  eventType: string;
  createdAt: string;
  authorizationId: string;
  externalReferenceId: string;
  passId: string;
  actionLinkId?: string;
  maximumFareValue?: string;
  reservedValue?: string;
  capturedValue?: string;
  expiresAt?: string;
  reason?: string;
} | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object') {
    return null;
  }
  const record = parsed as Record<string, unknown>;
  const eventId = readString(record.eventId);
  const eventType = readString(record.eventType);
  const createdAt = readString(record.createdAt);
  const payload = record.payload;
  if (
    !eventId ||
    !eventType ||
    eventType !== headerEventType ||
    !createdAt ||
    !Number.isFinite(Date.parse(createdAt)) ||
    !payload ||
    typeof payload !== 'object'
  ) {
    return null;
  }

  const authorization = payload as Record<string, unknown>;
  const authorizationId = readString(authorization.authorizationId);
  const externalReferenceId = readString(authorization.externalReferenceId);
  const passId = readString(authorization.passId);
  if (!authorizationId || !externalReferenceId || !passId) {
    return null;
  }
  return {
    eventId,
    eventType,
    createdAt: new Date(createdAt).toISOString(),
    authorizationId,
    externalReferenceId,
    passId,
    actionLinkId: readString(authorization.actionLinkId),
    maximumFareValue: readString(authorization.maximumFareValue),
    reservedValue: readString(authorization.reservedValue),
    capturedValue: readString(authorization.capturedValue),
    expiresAt: readString(authorization.expiresAt),
    reason: readString(authorization.reason),
  };
}

function buildSynchronizationPayload(
  webhook: NonNullable<ReturnType<typeof parseWebhookBody>>,
  session: Awaited<ReturnType<typeof findRideCodeSessionById>> & {},
) {
  if (!session) {
    return null;
  }
  const status: 'Authorized' | 'Entered' | 'Captured' | 'Released' | 'Expired' =
    webhook.eventType === 'RideAuthorizationGranted'
      ? 'Authorized'
      : webhook.eventType === 'RideAuthorizationEntered'
        ? 'Entered'
        : webhook.eventType === 'RideAuthorizationCaptured'
          ? 'Captured'
          : webhook.reason === 'authorization_expired'
            ? 'Expired'
            : 'Released';
  const authorizationExpiresAt = webhook.expiresAt ?? session.authorizationExpiresAt;
  if (!authorizationExpiresAt) {
    return null;
  }
  // 票价上限只在授权（Granted）阶段接受上游取值；后续阶段一律沿用会话内的值，
  // 避免重放事件把已结算会话的票价上限改大（issue #67）。
  const maximumFareValue =
    status === 'Authorized'
      ? (webhook.maximumFareValue ?? session.maximumFareValue)
      : session.maximumFareValue;
  return {
    sessionId: session.id,
    authorizationId: webhook.authorizationId,
    ...(webhook.actionLinkId ? { actionLinkId: webhook.actionLinkId } : {}),
    passId: webhook.passId,
    status,
    maximumFareValue,
    reservedValue: webhook.reservedValue ?? (status === 'Entered' ? maximumFareValue : '0'),
    ...(status === 'Captured' && webhook.capturedValue
      ? { capturedValue: webhook.capturedValue }
      : {}),
    authorizationExpiresAt,
    occurredAt: webhook.createdAt,
  };
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
