import type { OpenMapStationRecord } from './openmap-transit-network';

interface StationGroupLine {
  id: string;
  name?: string;
  isPointOnly?: boolean;
  mode?: string;
  type?: string;
}

/** 国铁散点/明确铁路类型不是地铁换乘站；不能按站名里的“火车站”判断。 */
export function isOpenMapRailwayLine(line: StationGroupLine): boolean {
  return (
    line.isPointOnly === true ||
    /^(?:rwy|railway|railroad|national[-_ ]?rail|china[-_ ]?railway|cr)$/iu.test(line.id) ||
    /^(?:铁路|国铁|中国铁路|国家铁路|china railway|national rail)$/iu.test(
      line.name?.trim() ?? '',
    ) ||
    /^(?:railway|railroad|national[-_ ]?rail)$/iu.test(line.mode ?? line.type ?? '')
  );
}

export function isOpenMapRailwayStation(station: Pick<OpenMapStationRecord, 'type'>): boolean {
  // rdot/rtsf 也用于上海火车站等真实地铁站的铁路接驳标记，是否属于地铁由线路关系决定。
  return /^(?:rwy|rail|railway|railroad|train|national[-_ ]?rail|国铁|铁路)$/iu.test(
    station.type ?? '',
  );
}

export interface MetroStationGroupInput {
  id: string;
  name: string;
  lineIds: readonly string[];
  railway?: boolean;
}

export interface MetroStationGroup {
  id: string;
  name: string;
  memberIds: string[];
}

function normalizeName(name: string): string {
  return name.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
}

/**
 * 仅分组查询展示，不重写源站点/站序。线路括注须与本站所属线路名称或 ID 一致；
 * “西站/南站”、不明括注和铁路站不会被去后缀合并。同一线路的两个独立站也不合并。
 */
export function groupMetroStations(
  stations: readonly MetroStationGroupInput[],
  lines: readonly StationGroupLine[],
): MetroStationGroup[] {
  const lineNames = new Map(
    lines.map((line) => [line.id, [line.id, line.name ?? ''].map(normalizeName)]),
  );
  const buckets = new Map<string, Array<{ station: MetroStationGroupInput; baseName: string }>>();
  for (const station of stations) {
    let baseName = station.name.trim();
    const qualified = /^(.*?)\s*[（(]([^（）()]+)[）)]$/u.exec(baseName);
    if (qualified && qualified[1]?.trim()) {
      const qualifier = normalizeName(qualified[2]!);
      if (station.lineIds.some((id) => lineNames.get(id)?.includes(qualifier))) {
        baseName = qualified[1]!.trim();
      }
    }
    const key = station.railway ? `railway:${station.id}` : normalizeName(baseName);
    const bucket = buckets.get(key) ?? [];
    bucket.push({ station, baseName });
    buckets.set(key, bucket);
  }

  const result: MetroStationGroup[] = [];
  for (const bucket of buckets.values()) {
    // 优先无括注的站名，以源 ID 的稳定顺序作后备；与线路输入顺序无关。
    bucket.sort((left, right) => {
      const leftBare = normalizeName(left.station.name) === normalizeName(left.baseName);
      const rightBare = normalizeName(right.station.name) === normalizeName(right.baseName);
      return (
        Number(rightBare) - Number(leftBare) || left.station.id.localeCompare(right.station.id)
      );
    });
    const partitions: Array<{ members: typeof bucket; lineIds: Set<string> }> = [];
    for (const item of bucket) {
      const partition = partitions.find(
        (part) => !item.station.lineIds.some((id) => part.lineIds.has(id)),
      );
      if (partition) {
        partition.members.push(item);
        for (const id of item.station.lineIds) partition.lineIds.add(id);
      } else {
        partitions.push({ members: [item], lineIds: new Set(item.station.lineIds) });
      }
    }
    for (const partition of partitions) {
      const first = partition.members[0]!;
      result.push({
        id: first.station.id,
        name: partition.members.length > 1 ? first.baseName : first.station.name,
        memberIds: partition.members.map(({ station }) => station.id),
      });
    }
  }
  return result;
}
