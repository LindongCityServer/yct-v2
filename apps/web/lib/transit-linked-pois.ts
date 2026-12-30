import type {
  PoiSubmission,
  TransitDataRevision,
  TransitLineSnapshot,
  TransitStationPoiBindingSnapshot,
  TransitStationSnapshot,
} from '@yct/contracts';
import { findLocalPoiSubmission, listPoiSubmissions } from './poi-submission-store';
import {
  createPoiSubmissionByAdmin,
  publishPoiSubmission,
  reviewPoiSubmission,
  submitPoiSubmissionByAdmin,
  updatePoiSubmissionByAdmin,
} from './poi-submission-workflow';
import { getStationPoiCategoryId, getTransitPoiMarkerModes } from './transit-station-mode';

type Binding = TransitStationPoiBindingSnapshot;
type Mode = TransitLineSnapshot['mode'];

/** 只查本地投稿；底图标记、旧站点和线路派生标记均不在这个仓储。 */
async function localPoints(refs: Binding[]) {
  const ids = new Set(
    refs.map((ref) => ref.markerId).filter((id) => id.startsWith('poi-local_poi_')),
  );
  const points = new Map<string, PoiSubmission>();
  if (ids.size) {
    for (const poi of await listPoiSubmissions()) {
      const id = `poi-${poi.id}`;
      if (ids.has(id)) points.set(id, poi);
    }
  }
  return { ids, points };
}

/** 保存时用最新记录纠正客户端的名称和分类，但不擅自移动用户编辑的坐标。 */
export async function resolveStationBindings(refs: Binding[], modes: Mode[]) {
  const { ids, points } = await localPoints(refs);
  for (const ref of refs) {
    if (ref.markerId.startsWith('transit-station-'))
      return `「${ref.label}」是临时站点标记，请直接复用车站。`;
    if (!ids.has(ref.markerId)) continue;
    const poi = points.get(ref.markerId);
    if (!poi || poi.status === 'archived' || poi.status === 'rejected') {
      return `地点「${ref.label}」已被驳回、归档或移除，请重新选择。`;
    }
    if (!getTransitPoiMarkerModes(poi).some((mode) => modes.includes(mode))) {
      return `地点「${poi.title}」的最新分类与交通方式不匹配，请重新选择。`;
    }
    ref.categoryId = poi.categoryId;
    ref.label = poi.title;
  }
}

/** 首次保存后继续拖动时，仅跟随尚未被别人单独移动的本线草稿。 */
export async function moveLinkedDraft(
  station: TransitStationSnapshot,
  next: TransitStationSnapshot,
  actorId: string,
) {
  if (
    !station.createdPoiId ||
    next.x === undefined ||
    next.z === undefined ||
    next.boundPoiMarkerId !== `poi-${station.createdPoiId}` ||
    (next.x === station.x && next.z === station.z)
  )
    return;
  const poi = await findLocalPoiSubmission(station.createdPoiId);
  if (
    poi?.status !== 'draft' ||
    poi.geometry.type !== 'Point' ||
    poi.geometry.coordinates[0] !== station.x ||
    poi.geometry.coordinates[1] !== station.z
  )
    return;
  const result = await updatePoiSubmissionByAdmin({
    ...poi,
    poiId: poi.id,
    actorId,
    geometry: { type: 'Point', coordinates: [next.x, next.z] },
  });
  if (!result.ok) return result.message ?? `无法移动地点「${poi.title}」。`;
}

/** 调用者已验证站序，且使用联合事务。只写本次新建的站点，绝不修改复用的 POI。 */
export async function createLinkedStationPoi(
  station: TransitStationSnapshot,
  line: TransitLineSnapshot,
  actorId: string,
) {
  if (station.x === undefined || station.z === undefined)
    return `站点「${station.name}」缺少坐标。`;
  const result = await createPoiSubmissionByAdmin({
    actorId,
    asDraft: true,
    title: station.name,
    categoryId: getStationPoiCategoryId(line.mode),
    geometry: { type: 'Point', coordinates: [station.x, station.z] },
  });
  const poi = result.submission;
  if (!result.ok || !poi) return result.message ?? `无法创建「${station.name}」的地点。`;
  station.createdPoiId = poi.id;
  station.createdPoiLineSourceId = line.sourceId;
  station.boundPoiMarkerId = `poi-${poi.id}`;
  station.boundPoiLabel = poi.title;
  station.boundPoiRefs = [
    { markerId: station.boundPoiMarkerId, label: poi.title, categoryId: poi.categoryId },
  ];
}

/** 只有服务端记录的创建关系且仍在本站绑定中，才允许联动审核。 */
export async function checkLinePois(
  revision: TransitDataRevision,
  line: TransitLineSnapshot,
  actorId: string,
  action: 'submit' | 'publish' | 'approve_publish',
  expectedPoiIds?: string[],
): Promise<string | undefined> {
  const stationIds = new Set(line.stationSourceIds);
  const owned = new Set<string>();
  const refs: Binding[] = line.stops.flatMap((stop) => stop.stopLocationRefs ?? []);
  for (const station of revision.stations) {
    if (!stationIds.delete(station.sourceId)) continue;
    const bindings = [...(station.boundPoiRefs ?? [])];
    if (station.boundPoiMarkerId) {
      bindings.push({
        markerId: station.boundPoiMarkerId,
        label: station.boundPoiLabel ?? station.name,
      });
    }
    refs.push(...bindings);
    if (
      station.createdPoiLineSourceId === line.sourceId &&
      station.createdPoiId &&
      bindings.some((ref) => ref.markerId === `poi-${station.createdPoiId}`)
    ) {
      owned.add(station.createdPoiId);
    }
  }
  if (stationIds.size || line.stationSourceIds.length < 2)
    return `线路「${line.name}」站序不完整。`;
  if (
    action === 'approve_publish' &&
    expectedPoiIds &&
    (owned.size !== new Set(expectedPoiIds).size || expectedPoiIds.some((id) => !owned.has(id)))
  ) {
    return '关联的站点 POI 已变化，请重新核对后再发布。';
  }
  const { ids, points } = await localPoints(refs);
  for (const markerId of ids) {
    const poi = points.get(markerId);
    if (!poi || poi.status === 'archived' || poi.status === 'rejected') {
      return `地点「${poi?.title ?? refs.find((ref) => ref.markerId === markerId)?.label}」已被驳回、归档或移除，请检查绑定。`;
    }
    if (poi.status === 'published') continue;
    if (!owned.has(poi.id)) {
      // 已过审地点可供管理员引用，并不意味着允许替另一份投稿执行公开发布。
      if (action !== 'submit' && poi.status !== 'approved')
        return `引用的地点「${poi.title}」尚未通过审核，请先单独审核。`;
      continue;
    }
    if (action === 'publish') return `随线创建的「${poi.title}」尚未发布，请使用“一键审核并发布”。`;
    if (!getTransitPoiMarkerModes(poi).includes(line.mode) || poi.geometry.type !== 'Point') {
      return `随线地点「${poi.title}」的分类或几何已更改，请检查绑定。`;
    }
    const target = { poiId: poi.id, actorId };
    const actions = [];
    if (poi.status === 'draft') actions.push(() => submitPoiSubmissionByAdmin(target));
    if (action === 'approve_publish') {
      if (poi.status !== 'approved')
        actions.push(() => reviewPoiSubmission({ ...target, decision: 'approved' }));
      actions.push(() => publishPoiSubmission(target));
    }
    for (const run of actions) {
      const result = await run();
      if (!result.ok || !result.submission)
        return `地点「${poi.title}」：${result.message ?? '状态更新失败'}`;
    }
  }
}
