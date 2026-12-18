import type { YctEventType } from '@yct/contracts';
import { getAppEventBus } from './app-event-bus';
import { clearTransitLinePoiMarkerCache } from './map-transit-line-markers';
import { clearTransitOverviewCache } from './transit-data';
import { clearTransitNetworkHealthReportCache } from './transit-network-health';
import { clearTransitNetworkPlanningDataCache } from './transit-network-planning-data';

const cacheInvalidationEventTypes = [
  'TransitDataRevisionPublished',
  'TransitDataRevisionStationUpdated',
  'TransitDataRevisionStationCreated',
  'TransitDataRevisionLineUpdated',
  'TransitDataRevisionLineCreated',
  'TransitDataRevisionLineDeleted',
  'TransitLineApprovalChanged',
  'TransitOperationStatusChanged',
  'TransitModeProfileCreated',
  'TransitModeProfileDeleted',
  'TransitModeProfileUpdated',
  'TravelSchedulePublished',
  'TravelScheduleTripEdited',
  'TravelScheduleTripTimingUpdated',
  'TravelScheduleTripCreated',
  'TravelScheduleTripDeleted',
  'TravelScheduleTripApprovalChanged',
] as const satisfies readonly YctEventType[];

/** POI 变更会进入规划地点数据，需要同时清掉地点缓存与报告缓存。 */
const planningDataInvalidationEventTypes = [
  'PoiPublished',
  'PoiSubmissionUpdated',
  'PoiArchived',
] as const satisfies readonly YctEventType[];

let registered = false;

export function ensureTransitCacheInvalidationListenersRegistered(): void {
  if (registered) {
    return;
  }

  registered = true;
  const eventBus = getAppEventBus();
  for (const eventType of cacheInvalidationEventTypes) {
    eventBus.subscribe(eventType, async () => {
      clearTransitOverviewCache();
      clearTransitLinePoiMarkerCache();
      clearTransitNetworkHealthReportCache();
    });
  }
  for (const eventType of planningDataInvalidationEventTypes) {
    eventBus.subscribe(eventType, async () => {
      clearTransitNetworkPlanningDataCache();
      clearTransitNetworkHealthReportCache();
    });
  }
}
