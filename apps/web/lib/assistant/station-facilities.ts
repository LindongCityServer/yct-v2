import type { TransitStationDetailSnapshot } from '@yct/contracts';
import type { SpatialMarker } from '../map-spatial-query';
import { getGeometryCenter } from '../map-spatial';

/**
 * 站点设施与出口检索：设施是站点的属性，不是站名的一部分。
 * 这里建立 facilityType → stationIds 的倒排视图，并把出口当成可检索实体。
 */

interface FacilityAlias {
  type: string;
  label: string;
  terms: string[];
}

const facilityAliases: FacilityAlias[] = [
  { type: 'nursing-room', label: '母婴室', terms: ['母婴室', '哺乳室', '育婴室'] },
  { type: 'restroom', label: '卫生间', terms: ['卫生间', '洗手间', '厕所'] },
  {
    type: 'accessible-restroom',
    label: '无障碍卫生间',
    terms: ['无障碍卫生间', '无障碍厕所'],
  },
  { type: 'elevator', label: '电梯', terms: ['电梯', '直梯'] },
  { type: 'escalator', label: '自动扶梯', terms: ['扶梯', '自动扶梯', '手扶梯'] },
  { type: 'wheelchair-lift', label: '轮椅升降机', terms: ['轮椅升降机', '升降机'] },
  {
    type: 'passenger-service-center',
    label: '客服中心',
    terms: ['客服中心', '服务中心', '问询处'],
  },
  { type: 'ticket-machine', label: '售票机', terms: ['售票机', '自动售票'] },
  { type: 'waiting-room', label: '候车室', terms: ['候车室', '休息室'] },
  { type: 'police', label: '警务室', terms: ['警务室', '派出所', '警察'] },
];

export interface StationFacilityQuery {
  type: string;
  label: string;
}

/** 归一化设施类型：数据里可能写成 nursing_room / nursingRoom。 */
export function normalizeFacilityType(value: string): string {
  return value
    .trim()
    .toLocaleLowerCase()
    .replace(/([a-z])([A-Z])/gu, '$1-$2')
    .replace(/_/gu, '-');
}

/** 识别“哪些站有母婴室/卫生间/电梯”这类按设施找站的问法。 */
export function detectStationFacilityQuery(query: string): StationFacilityQuery | undefined {
  for (const alias of facilityAliases) {
    if (alias.terms.some((term) => query.includes(term))) {
      return { type: alias.type, label: alias.label };
    }
  }
  return undefined;
}

export interface StationFacilityMatch {
  stationName: string;
  lineNames: string[];
  floors: string[];
}

/** 设施倒排：按设施类型找出所有登记过的站点。 */
export function findStationsWithFacility(
  stations: TransitStationDetailSnapshot[],
  facilityType: string,
): StationFacilityMatch[] {
  const target = normalizeFacilityType(facilityType);
  const matches = new Map<string, StationFacilityMatch>();
  for (const station of stations) {
    const facilities = [...station.facilities, ...(station.facilitiesUpwards ?? [])];
    const hit = facilities.some((facility) => normalizeFacilityType(facility.type) === target);
    if (!hit) {
      continue;
    }
    const entry = matches.get(station.stationName) ?? {
      stationName: station.stationName,
      lineNames: [],
      floors: [],
    };
    if (station.lineName && !entry.lineNames.includes(station.lineName)) {
      entry.lineNames.push(station.lineName);
    }
    for (const facility of facilities) {
      if (
        normalizeFacilityType(facility.type) === target &&
        facility.floor &&
        !entry.floors.includes(facility.floor)
      ) {
        entry.floors.push(facility.floor);
      }
    }
    matches.set(station.stationName, entry);
  }
  return [...matches.values()].sort((left, right) =>
    left.stationName.localeCompare(right.stationName, 'zh-CN'),
  );
}

/** “未登记”不等于“没有”：资料缺失时必须区分。 */
export function buildFacilityMissingGuidance(label: string): string {
  return `站点资料中没有登记「${label}」的站点，这不等于所有站点都没有${label}；回答要说明“未登记”，不要断言“没有”。`;
}

export interface StationExitMatch {
  stationName: string;
  code: string;
  description?: string;
  floor?: string;
  /** 到本站中心的直线距离（地图格）；没有坐标时不填。 */
  distance?: number;
  markerId?: string;
}

/** 出口视为独立实体：站点名 + 出口编号 + 方位/楼层 + 到站距离。 */
export function findStationExits(input: {
  stationName: string;
  stations: TransitStationDetailSnapshot[];
  markers: Array<{
    id: string;
    label: string;
    categoryId?: string;
    geometry: SpatialMarker['geometry'];
  }>;
}): StationExitMatch[] {
  const details = input.stations.filter((station) => station.stationName === input.stationName);
  if (details.length === 0) {
    return [];
  }
  const stationMarker = input.markers.find(
    (marker) => marker.categoryId === 'metro-station' && marker.label === input.stationName,
  );
  const center = stationMarker ? getGeometryCenter(stationMarker.geometry) : undefined;
  const byCode = new Map<string, StationExitMatch>();
  for (const detail of details) {
    for (const exit of detail.exits) {
      if (!exit.code || byCode.has(exit.code)) {
        continue;
      }
      const marker = exit.placeMarkerId
        ? input.markers.find((entry) => entry.id === exit.placeMarkerId)
        : undefined;
      const coordinate = marker ? getGeometryCenter(marker.geometry) : undefined;
      byCode.set(exit.code, {
        stationName: input.stationName,
        code: exit.code,
        description: exit.description,
        floor: exit.floor,
        distance:
          center && coordinate
            ? Math.round(Math.hypot(coordinate[0] - center[0], coordinate[1] - center[1]))
            : undefined,
        markerId: marker?.id,
      });
    }
  }
  return [...byCode.values()].sort(
    (left, right) =>
      (left.distance ?? Number.POSITIVE_INFINITY) - (right.distance ?? Number.POSITIVE_INFINITY),
  );
}

/** 从问句里找出站点资料中真实存在的站名，优先取最长匹配。 */
export function findStationMention(
  query: string,
  stations: Array<{ stationName: string }>,
): string | undefined {
  return [...new Set(stations.map((station) => station.stationName))]
    .filter((name) => name.length >= 2 && query.includes(name))
    .sort((left, right) => right.length - left.length)[0];
}

export function isExitQuery(query: string): boolean {
  return /出口|出站口|进站口|出入口/u.test(query);
}
