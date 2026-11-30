/**
 * 旧版 RMP 沈阳示例的静态出入口 / 无障碍电梯资料（历史兼容专用）。
 *
 * **新示例线网已切到 CGo OpenMap 沈阳**：出入口、方位、是否关闭与无障碍电梯由服务端从
 * `data_exits.js` + `data_facilities.js` 动态解析，随 `/api/materials/transit-network-projects/sample`
 * 的 `supplement.stations` 下发（`nodeId` 是 OpenMap 车站 id，线路键是 `shenyang:SYM01` 形式）。
 *
 * 本模块与 `data/shenyang-sample-station-exits.json` 只在以下场景兜底，**不得删除**：
 * - 旧 RMP 项目 / 本机草稿：节点 ID 仍是 RMP 的 `stn_*`、线路键仍是 `shenyang:sy1…`；
 * - 无网/旧数据回放：工程资料层没有出口时，仍能看到旧示例的沈阳出口。
 *
 * 键是 RMP nodeId、线路键是 `shenyang:sy*`，与 OpenMap 快照不一致，新路径不要直接使用。
 */
import type { MaterialTransitStationExit, MaterialTransitStationProfile } from '@yct/contracts';
import sampleStationExits from './data/shenyang-sample-station-exits.json';

export interface ShenyangSampleExit {
  code: string;
  description?: string;
  direction?: 'upwards' | 'downwards';
  orientation?: 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';
  status?: 'open' | 'closed' | 'reserved';
  order?: number;
  lineKeys?: string[];
  hasAccessibleElevator?: boolean;
  facilities?: Array<{ symbolIcon: string; description: string }>;
}

export interface ShenyangSampleLineGroup {
  lineKey: string;
  lineName: string;
  exits: ShenyangSampleExit[];
}

export interface ShenyangSampleStationProfile {
  nodeId: string;
  stationName: string;
  lineGroups: ShenyangSampleLineGroup[];
}

interface ShenyangSampleStationExitsFile {
  version: number;
  generatedAt: string;
  source: string;
  /** 兼容性说明：旧 RMP 示例专用，新示例线网走 OpenMap supplement.stations。 */
  compatibilityNote?: string;
  stations: ShenyangSampleStationProfile[];
}

const stationExitsFile = sampleStationExits as ShenyangSampleStationExitsFile;
const profilesByName = new Map(
  stationExitsFile.stations.map((profile) => [profile.stationName, profile] as const),
);
const profilesByNodeId = new Map(
  stationExitsFile.stations.map((profile) => [profile.nodeId, profile] as const),
);
export const SHENYANG_SAMPLE_STATION_PROFILES = stationExitsFile.stations;

export function getShenyangSampleStationProfile(
  stationName: string,
): ShenyangSampleStationProfile | undefined {
  return profilesByName.get(stationName.trim());
}

export function getShenyangSampleStationProfileByNodeId(
  nodeId: string,
): ShenyangSampleStationProfile | undefined {
  return profilesByNodeId.get(nodeId);
}

export const SHENYANG_SAMPLE_STATION_EXITS_SOURCE = stationExitsFile.source;

const line3GroundStationNames = new Set([
  '李达',
  '铁西汽车工厂',
  '马贝',
  '中德大街',
  '细河悠谷',
  '翟家',
  '工业大学',
  '宁官',
  '余良',
]);

export function isShenyangSampleGroundStation(stationName: string): boolean {
  return line3GroundStationNames.has(stationName.trim());
}

function toMaterialExit(exit: ShenyangSampleExit, index: number): MaterialTransitStationExit {
  return {
    code: exit.code,
    description: exit.description,
    direction: exit.direction,
    orientation: exit.orientation,
    status: exit.status,
    order: exit.order ?? index,
    lineKeys: exit.lineKeys,
  };
}

/**
 * 单个静态资料 → 「管理车站资料」/ 模板库通用的 profile（旧 RMP 项目兼容专用）。
 * 新示例线网不走这里：OpenMap 城市数据由服务端直接产出同结构的 `supplement.stations`。
 */
export function toShenyangSampleMaterialProfile(
  profile: ShenyangSampleStationProfile,
): MaterialTransitStationProfile {
  const byCode = new Map<string, MaterialTransitStationExit>();
  const lineGroups = profile.lineGroups.map((group) => ({
    lineKey: group.lineKey,
    lineName: group.lineName,
    exits: group.exits.map((exit, index) => {
      const mapped = toMaterialExit(exit, index);
      if (!byCode.has(mapped.code)) byCode.set(mapped.code, mapped);
      return mapped;
    }),
  }));
  const isLine3Ground =
    line3GroundStationNames.has(profile.stationName) &&
    profile.lineGroups.some((group) => group.lineName === '3号线');
  return {
    nodeId: profile.nodeId,
    exits: Array.from(byCode.values()),
    lineGroups,
    structure: {
      position: isLine3Ground ? ('ground' as const) : ('underground' as const),
      overGround: isLine3Ground,
      platforms: profile.lineGroups.map((group) => ({ lineKeys: [group.lineKey] })),
    },
  };
}

/**
 * 给「管理车站资料」和旧版模板库兜底用的 profile（旧 RMP 项目兼容）：
 * - `exits` 是平铺去重，资料面板靠它统计“已填出口”；
 * - `lineGroups` 保留按线路分组的出口；
 * - 沈阳 3 号线李达—余良补 `structure.overGround`，与地上站语义一致。
 */
export function buildShenyangSamplePanelProfiles(): MaterialTransitStationProfile[] {
  return stationExitsFile.stations.map(toShenyangSampleMaterialProfile);
}
