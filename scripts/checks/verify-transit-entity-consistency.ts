/**
 * 实体数据口径校验：线路站数、站点描述线路集合与地图标记快照必须一致。
 *
 * 用法：pnpm assistant:consistency:check
 * 没有配置运行数据时跳过（退出 0），避免本地评测环境误报。
 */
import { readLegacyTransitSnapshot } from '../../apps/web/lib/legacy-transit';
import { readPublicMapMarkerSnapshot } from '../../apps/web/lib/map-marker-public-snapshot-store';
import { readPublishedTransitEntitySnapshot } from '../../apps/web/lib/published-transit-read-model';
import {
  checkStationDescriptionConsistency,
  type StationLineSource,
} from '../../apps/web/lib/assistant/station-consistency';
import type { TransitLineSnapshot, TransitStationDetailSnapshot } from '@yct/contracts';

function fail(message: string): void {
  failures.push(message);
}

const failures: string[] = [];
const warnings: string[] = [];

const published = await readPublishedTransitEntitySnapshot();
const legacy = await readLegacyTransitSnapshot();
const lines: TransitLineSnapshot[] = published?.lines ?? legacy.snapshot?.lines ?? [];
const stationDetails: TransitStationDetailSnapshot[] =
  published?.stationDetails ?? legacy.snapshot?.stationDetails ?? [];

if (lines.length === 0 && stationDetails.length === 0) {
  console.log('SKIP 未配置已发布线网或旧站数据，跳过实体一致性校验。');
  process.exit(0);
}

for (const line of lines) {
  if (line.stationSourceIds.length === 0) {
    fail(`线路「${line.name}」没有站序（stationSourceIds 为空）。`);
    continue;
  }
  const uniqueStations = new Set(line.stationSourceIds);
  if (uniqueStations.size !== line.stationSourceIds.length) {
    fail(`线路「${line.name}」站序存在重复站点。`);
  }
}

// 旧站数据与已发布线网同时存在时，标记口径差异，便于确认评测使用哪个版本。
if (published && legacy.snapshot) {
  const publishedByName = new Map(published.lines.map((line) => [line.name, line]));
  for (const legacyLine of legacy.snapshot.lines) {
    const current = publishedByName.get(legacyLine.name);
    if (!current) {
      continue;
    }
    if (
      current.stationSourceIds.length !== legacyLine.stationSourceIds.length ||
      current.stationSourceIds.join('>') !== legacyLine.stationSourceIds.join('>')
    ) {
      warnings.push(
        `线路「${legacyLine.name}」旧站 ${legacyLine.stationSourceIds.length} 站，已发布 ${current.stationSourceIds.length} 站；回答与测试应以已发布线网为准。`,
      );
    }
  }
}

const markerSnapshot = await readPublicMapMarkerSnapshot();
const markers = markerSnapshot?.snapshot.markers ?? [];
const lineByName = new Map(lines.map((line) => [line.name, line]));
const stationSourcesByName = new Map<string, StationLineSource[]>();
for (const station of stationDetails) {
  const list = stationSourcesByName.get(station.stationName) ?? [];
  list.push(station);
  stationSourcesByName.set(station.stationName, list);
}

for (const marker of markers) {
  if (marker.categoryId === 'transit-line') {
    const line = lineByName.get(marker.label);
    const declaredCount = /(\d+)\s*站/u.exec(marker.description ?? '')?.[1];
    if (line && declaredCount && Number(declaredCount) !== line.stationSourceIds.length) {
      fail(
        `线路标记「${marker.label}」描述 ${declaredCount} 站，与线路实体 ${line.stationSourceIds.length} 站不一致。`,
      );
    }
    continue;
  }

  const stations = stationSourcesByName.get(marker.label);
  if (!stations || stations.length === 0) {
    continue;
  }
  const result = checkStationDescriptionConsistency({
    description: marker.description,
    stations,
  });
  if (result.conflict) {
    fail(
      `站点「${marker.label}」POI 描述线路为 ${result.declaredLines.join('、')} 号线，结构化站点为 ${result.structuredLines.join('、')}。`,
    );
  }
}

for (const warning of warnings) {
  console.warn(`WARN ${warning}`);
}
for (const failure of failures) {
  console.error(`FAIL ${failure}`);
}

if (failures.length > 0) {
  console.error(`\n实体一致性校验失败：${failures.length} 项。`);
  process.exit(1);
}
console.log(`实体一致性校验通过：${lines.length} 条线路、${stationDetails.length} 条站点详情。`);
