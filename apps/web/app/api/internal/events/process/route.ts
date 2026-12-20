import { NextRequest, NextResponse } from 'next/server';
import { flushAdminActivityNotifications } from '../../../../../lib/admin-activity-notification';
import { ensureAdminActivityNotificationListenersRegistered } from '../../../../../lib/admin-activity-notification-listeners';
import { replayPendingAppEvents } from '../../../../../lib/app-event-bus';
import {
  authorizeInternalTaskRequest,
  readInternalTaskJsonBody,
  readInternalTaskLimit,
} from '../../../../../lib/internal-task-auth';
import { ensureNotificationDeliveryListenersRegistered } from '../../../../../lib/notification-delivery-listeners';
import { ensureRideCodeListenersRegistered } from '../../../../../lib/ride-code-workflow';
import { ensureRoutingTopologyInvalidationListenersRegistered } from '../../../../../lib/routing-topology-invalidation-listeners';
import { ensureTransitCacheInvalidationListenersRegistered } from '../../../../../lib/transit-cache-invalidation-listeners';

export async function POST(request: NextRequest) {
  const unauthorized = authorizeInternalTaskRequest(request, '内部事件 Outbox 重放任务');
  if (unauthorized) {
    return unauthorized;
  }

  ensureNotificationDeliveryListenersRegistered();
  ensureRideCodeListenersRegistered();
  ensureRoutingTopologyInvalidationListenersRegistered();
  ensureTransitCacheInvalidationListenersRegistered();
  ensureAdminActivityNotificationListenersRegistered();
  const body = await readInternalTaskJsonBody(request);
  const result = await replayPendingAppEvents(readInternalTaskLimit(body));
  await flushAdminActivityNotifications();
  return NextResponse.json(result);
}
