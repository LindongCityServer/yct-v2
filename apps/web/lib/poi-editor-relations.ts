import type { MapMarkerSnapshot, PoiSubmission } from '@yct/contracts';

type Marker = MapMarkerSnapshot['markers'][number];
type Relation = Pick<Marker, 'parentMarkerId' | 'boundRegionMarkerIds'>;

export function hasPoiOwner(marker: Relation, ownerId: string) {
  return marker.parentMarkerId === ownerId || !!marker.boundRegionMarkerIds?.includes(ownerId);
}

/** 公开快照可补充译名，但投稿的关系（包括刚清空的字段）以管理员记录为准。 */
export function mergeEditablePoiMarkers(markers: Marker[], submissions: PoiSubmission[]) {
  const result = new Map(
    markers.filter((m) => !m.id.startsWith('transit-station-')).map((m) => [m.id, m]),
  );
  for (const item of submissions) {
    const id = `poi-${item.id}`;
    if (item.status === 'archived' || item.status === 'rejected') {
      result.delete(id);
      continue;
    }
    result.set(id, {
      ...result.get(id),
      id,
      label: item.title,
      categoryId: item.categoryId,
      geometry: item.geometry,
      spatial: item.spatial,
      iconFileName: item.iconFileName,
      parentMarkerId: item.parentMarkerId,
      boundRegionMarkerIds: item.boundRegionMarkerIds,
      floorLabel: item.floorLabel,
    });
  }
  return Array.from(result.values());
}

/** 只提交用户实际点击的差量；稍后加载到的地点不是一次“移除”。 */
export type PoiChildChanges = Map<string, boolean>;

export function selectedPoiChildren(
  markers: Marker[],
  ownerId: string | null,
  changes: PoiChildChanges,
) {
  const ids = new Set<string>();
  if (ownerId) {
    for (const marker of markers) {
      if (marker.id !== ownerId && hasPoiOwner(marker, ownerId)) ids.add(marker.id);
    }
  }
  for (const [id, add] of changes) {
    if (add) ids.add(id);
    else ids.delete(id);
  }
  return Array.from(ids);
}

export function changePoiOwner(marker: Relation, ownerId: string, add: boolean, area: boolean) {
  const regions = marker.boundRegionMarkerIds ?? [];
  if (!add) {
    return {
      parentMarkerId: marker.parentMarkerId === ownerId ? '' : (marker.parentMarkerId ?? ''),
      boundRegionMarkerIds: regions.filter((id) => id !== ownerId),
    };
  }
  // 区域可挂接已有直属父级的地点，不抢占其父级。
  if (area && marker.parentMarkerId && marker.parentMarkerId !== ownerId) {
    return {
      parentMarkerId: marker.parentMarkerId,
      boundRegionMarkerIds: Array.from(new Set([...regions, ownerId])),
    };
  }
  return { parentMarkerId: ownerId, boundRegionMarkerIds: regions };
}

export function poiAncestorIds(markers: Marker[], ownerId: string) {
  const byId = new Map(markers.map((marker) => [marker.id, marker]));
  const seen = new Set<string>();
  const pending = [ownerId];
  while (pending.length) {
    const id = pending.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    const marker = byId.get(id);
    if (marker?.parentMarkerId) pending.push(marker.parentMarkerId);
    if (marker?.boundRegionMarkerIds) pending.push(...marker.boundRegionMarkerIds);
  }
  return seen;
}

/** 保存前按本次表单里的上级及子地点一起校验，而不是只看打开弹窗时的上级。 */
export function wouldCreatePoiCycle(
  markers: Marker[],
  ownerId: string,
  proposed: Relation,
  changes: PoiChildChanges,
) {
  const current = markers.find((marker) => marker.id === ownerId);
  const parents = new Set([proposed.parentMarkerId, ...(proposed.boundRegionMarkerIds ?? [])]);
  for (const parentId of parents) {
    if (!parentId) continue;
    const existing = current && hasPoiOwner(current, parentId);
    if (existing && !changes.size) continue;
    const ancestors = poiAncestorIds(markers, parentId);
    if (!existing && ancestors.has(ownerId)) return true;
    for (const [childId, add] of changes) {
      if (add && ancestors.has(childId)) return true;
    }
  }
  return changes.get(ownerId) === true;
}
