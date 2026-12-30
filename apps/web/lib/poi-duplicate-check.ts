import type { MapMarkerSnapshot, PoiSubmission } from '@yct/contracts';
import { hasPoiOwner } from './poi-editor-relations';

type Marker = MapMarkerSnapshot['markers'][number];
type Center = (geometry: Marker['geometry']) => [number, number] | null;
type Decision = { markerId: string; markerLabel?: string; decision: 'ignored' | 'duplicate' };

export interface PoiConflictHint {
  marker: Pick<Marker, 'label' | 'id'>;
  reasons: string[];
  distanceBlocks: number | null;
  unavailable?: boolean;
}

function nameKey(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s|]+/g, '');
}

function isInfrastructure(categoryId?: string) {
  return /^(road|roadpoint|highway-s1|toll-gate|transit-line|player|pedestrian-path)$/.test(
    categoryId ?? '',
  );
}

/** 先按名称查找，再判断同层、距离和归属。单纯相邻只作周边参考。 */
export function createPoiDuplicateCheck(markers: Marker[], center: Center) {
  const byName = new Map<string, Marker[]>();
  const byId = new Map(markers.map((marker) => [marker.id, marker]));
  for (const marker of markers) {
    if (isInfrastructure(marker.categoryId) || marker.spatial?.networkKind) continue;
    const key = nameKey(marker.label);
    if (!key) continue;
    const items = byName.get(key) ?? [];
    items.push(marker);
    byName.set(key, items);
  }
  return (submission: PoiSubmission, decisions: Decision[], detail = false) => {
    const ownId = `poi-${submission.id}`;
    const decided = new Set(decisions.map((item) => item.markerId));
    const hints: PoiConflictHint[] = [];
    // 已处理的记录必须可以重置，即使候选已改名、移走、不再存在或超出前五条。
    for (const decision of decisions) {
      if (!detail && decision.decision === 'ignored') continue;
      const marker = byId.get(decision.markerId);
      hints.push({
        marker: marker ?? {
          id: decision.markerId,
          label: decision.markerLabel ?? decision.markerId,
        },
        unavailable: !marker,
        reasons: [marker ? '人工判断' : '历史判断，当前快照中未找到该地点'],
        distanceBlocks: null,
      });
    }
    if (
      (!detail && submission.status !== 'pending_review' && submission.status !== 'approved') ||
      isInfrastructure(submission.categoryId) ||
      submission.spatial?.networkKind
    )
      return hints;
    const candidates = byName.get(nameKey(submission.title));
    if (!candidates) return hints;
    const origin = center(submission.geometry);
    if (!origin) return hints;
    const matches: PoiConflictHint[] = [];
    for (const marker of candidates) {
      if (
        marker.id === ownId ||
        decided.has(marker.id) ||
        hasPoiOwner(marker, ownId) ||
        hasPoiOwner(submission, marker.id)
      )
        continue;
      if (
        marker.floorLabel &&
        submission.floorLabel &&
        nameKey(marker.floorLabel) !== nameKey(submission.floorLabel)
      )
        continue;
      if (
        marker.spatial?.worldId &&
        submission.spatial?.worldId &&
        marker.spatial.worldId !== submission.spatial.worldId
      )
        continue;
      const target = center(marker.geometry);
      if (!target) continue;
      const distanceBlocks = Math.hypot(target[0] - origin[0], target[1] - origin[1]);
      const sameCategory = marker.categoryId === submission.categoryId;
      if (distanceBlocks > (sameCategory ? 60 : 16)) continue;
      matches.push({
        marker,
        reasons: [sameCategory ? '同名、同分类且相近' : '同名且位置接近'],
        distanceBlocks,
      });
    }
    return hints.concat(matches.sort((a, b) => a.distanceBlocks! - b.distanceBlocks!).slice(0, 5));
  };
}
