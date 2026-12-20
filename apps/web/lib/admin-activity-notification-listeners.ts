import type { YctEvent } from '@yct/contracts';
import {
  isAdminActivityNotificationConfigured,
  notifyAdminActivity,
  type AdminActivityCategory,
  type AdminActivityNotificationPayload,
} from './admin-activity-notification';
import { getAppEventBus } from './app-event-bus';

let registered = false;

/**
 * 监听“新进入待审核队列”的领域事件，转发给 QQ 机器人私聊管理员。
 *
 * 只订阅新增待审核项的事件；审核通过/驳回、发布、编辑和浏览类事件不推送，
 * 避免把后台变成高频消息流。提醒失败只记日志，不影响业务写入。
 */
export function ensureAdminActivityNotificationListenersRegistered(): void {
  if (registered) {
    return;
  }

  registered = true;
  const eventBus = getAppEventBus();
  eventBus.subscribe('ContentSubmitted', handleAdminActivityEvent);
  eventBus.subscribe('ContentAssetImported', handleAdminActivityEvent);
  eventBus.subscribe('ContentAssetUploaded', handleAdminActivityEvent);
  eventBus.subscribe('ServiceEntrySubmitted', handleAdminActivityEvent);
  eventBus.subscribe('TransitDataRevisionSubmitted', handleAdminActivityEvent);
  eventBus.subscribe('TransitLineApprovalChanged', handleAdminActivityEvent);
  eventBus.subscribe('TransitLinesApprovalBatchChanged', handleAdminActivityEvent);
  eventBus.subscribe('TravelScheduleRevisionSubmitted', handleAdminActivityEvent);
  eventBus.subscribe('TravelScheduleTripApprovalChanged', handleAdminActivityEvent);
  eventBus.subscribe('TravelScheduleTripsApprovalBatchChanged', handleAdminActivityEvent);
  eventBus.subscribe('PoiSubmitted', handleAdminActivityEvent);
  eventBus.subscribe('MaterialDraftSubmitted', handleAdminActivityEvent);
}

async function handleAdminActivityEvent(event: YctEvent): Promise<void> {
  try {
    if (!isAdminActivityNotificationConfigured()) {
      return;
    }
    const payload = buildAdminActivityNotification(event);
    if (!payload) {
      return;
    }
    await notifyAdminActivity(payload);
  } catch (error) {
    // 提醒是业务写入后的旁路副作用，任何异常都不能让投稿/编辑请求失败。
    console.warn(
      `[admin-activity] 处理后台动态提醒失败：${event.eventId}（${
        error instanceof Error ? error.message : '未知错误'
      }）`,
    );
  }
}

/** 把领域事件转换成机器人 /admin-activity 的请求体；非“新增待审核”事件返回 null。 */
export function buildAdminActivityNotification(
  event: YctEvent,
): AdminActivityNotificationPayload | null {
  switch (event.type) {
    case 'ContentSubmitted':
      return createPayload(
        event,
        'content',
        event.payload.title || '未命名内容',
        event.payload.categoryId ? `分类：${event.payload.categoryId}` : undefined,
      );
    case 'ContentAssetImported':
      return createPayload(
        event,
        'content_asset',
        event.payload.fileName || '未命名素材',
        event.payload.referenceCount > 0
          ? `旧站素材导入，引用 ${event.payload.referenceCount} 处`
          : '旧站素材导入',
      );
    case 'ContentAssetUploaded':
      return createPayload(
        event,
        'content_asset',
        event.payload.fileName || '未命名素材',
        event.payload.mimeType ? `类型：${event.payload.mimeType}` : undefined,
      );
    case 'ServiceEntrySubmitted':
      return createPayload(
        event,
        'service',
        event.payload.title || '未命名服务入口',
        event.payload.categoryId ? `分类：${event.payload.categoryId}` : undefined,
      );
    case 'TransitDataRevisionSubmitted':
      return createPayload(
        event,
        'transit',
        `${event.payload.summary.lineCount} 条线路、${event.payload.summary.stationCount} 个站点提交审核`,
        `数据集：${event.payload.datasetId}`,
      );
    case 'TransitLineApprovalChanged':
      if (event.payload.nextStatus !== 'pending_review') {
        return null;
      }
      return createPayload(
        event,
        'transit',
        `线路提交审核：${event.payload.lineName || event.payload.lineSourceId}`,
        `数据集：${event.payload.datasetId}`,
      );
    case 'TransitLinesApprovalBatchChanged':
      if (event.payload.nextStatus !== 'pending_review' && event.payload.action !== 'submit') {
        return null;
      }
      return createPayload(
        event,
        'transit',
        `${event.payload.lineSourceIds.length} 条线路提交审核`,
        `数据集：${event.payload.datasetId}`,
      );
    case 'TravelScheduleRevisionSubmitted':
      return createPayload(
        event,
        'schedule',
        `${event.payload.summary.tripInstanceCount} 个班次提交审核`,
        `服务 ${event.payload.summary.serviceCount} 个、站点选项 ${event.payload.summary.stationOptionCount} 个`,
      );
    case 'TravelScheduleTripApprovalChanged':
      if (event.payload.nextStatus !== 'pending_review') {
        return null;
      }
      return createPayload(
        event,
        'schedule',
        `班次提交审核：${event.payload.lineName || event.payload.tripInstanceId}`,
      );
    case 'TravelScheduleTripsApprovalBatchChanged':
      if (event.payload.nextStatus !== 'pending_review' && event.payload.action !== 'submit') {
        return null;
      }
      return createPayload(
        event,
        'schedule',
        `${event.payload.tripInstanceIds.length} 个班次提交审核`,
      );
    case 'PoiSubmitted':
      return createPayload(
        event,
        'poi',
        event.payload.title || '未命名地点',
        event.payload.categoryId ? `分类：${event.payload.categoryId}` : undefined,
      );
    case 'MaterialDraftSubmitted':
      return createPayload(
        event,
        'material',
        '物料草稿提交审核',
        `模板：${event.payload.templateId}`,
      );
    default:
      return null;
  }
}

function createPayload(
  event: YctEvent,
  category: AdminActivityCategory,
  title: string,
  detail?: string,
): AdminActivityNotificationPayload {
  const payload: AdminActivityNotificationPayload = {
    eventId: event.eventId,
    category,
    title: title.trim(),
    actorType: event.actor.type,
    occurredAt: event.occurredAt,
  };
  const normalizedDetail = detail?.trim();
  if (normalizedDetail) {
    payload.detail = normalizedDetail;
  }
  return payload;
}
