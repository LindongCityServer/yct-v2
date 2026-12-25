import { applyLegacyMapMarkerOverrides } from './legacy-map-marker-override-store';
import { readPublicMapMarkerSnapshot } from './map-marker-public-snapshot-store';
import { getPoiAccessPathError, type PoiEntrance } from './poi-access-path';
import { listPublishedPublicPoiSubmissions } from './poi-submission-store';

/** 快照用于定位外部标记；本地投稿和覆盖可能比最近一次地图读取更新。 */
export async function readPoiBindingMarkers() {
  const [record, published] = await Promise.all([
    readPublicMapMarkerSnapshot(),
    listPublishedPublicPoiSubmissions(),
  ]);
  const legacy = await applyLegacyMapMarkerOverrides({
    fetchedAt: record?.snapshot.fetchedAt ?? '',
    markers:
      record?.snapshot.markers.filter((marker) => !marker.id.startsWith('poi-local_poi_')) ?? [],
  });
  return [
    ...legacy.markers,
    ...published.map((poi) => ({
      ...poi,
      id: `poi-${poi.id}`,
      label: poi.title,
    })),
  ];
}

export async function validatePoiAccessPath(entrance: PoiEntrance) {
  if (!entrance.accessPathMarkerId?.trim()) return;
  const message = getPoiAccessPathError(entrance, await readPoiBindingMarkers());
  if (message) return { ok: false, status: 400, error: 'invalid_poi_access_path', message };
}
