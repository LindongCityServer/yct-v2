'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MapMarkerSnapshot, PoiSubmissionStatus } from '@yct/contracts';
import { appPath } from '../lib/app-paths';
import { subscribeAdminDataChanged } from '../lib/client-admin-data-events';
import { isVisualRoadMarker } from '../lib/transit-line-visual-routing';
import { getTransitPoiMarkerModes } from '../lib/transit-station-mode';

type Marker = MapMarkerSnapshot['markers'][number];
type StationPoi = Marker & { status: PoiSubmissionStatus };

/** 只替换本地站点候选，不重载线路、底图或编辑历史。 */
export function useTransitStationPois(baseMarkers: Marker[]) {
  const [items, setItems] = useState<StationPoi[] | null>(null);
  const etag = useRef<string | null>(null);
  const activeRequest = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    activeRequest.current?.abort();
    const request = new AbortController();
    activeRequest.current = request;
    const timeout = window.setTimeout(() => request.abort(), 8_000);
    try {
      const response = await fetch(appPath('/api/admin/transit/station-pois'), {
        cache: 'no-store',
        signal: request.signal,
        headers: etag.current ? { 'If-None-Match': etag.current } : {},
      });
      if (request.signal.aborted || response.status === 304) return;
      if (response.status === 401 || response.status === 403) {
        etag.current = null;
        setItems(null);
        return;
      }
      if (!response.ok) return;
      const result = (await response.json()) as { items?: StationPoi[] };
      if (request.signal.aborted || !Array.isArray(result.items)) return;
      etag.current = response.headers.get('etag');
      setItems(result.items);
    } catch {
      // 网络中断时保留上次成功的候选；提交时仍由服务端核对实际状态。
    } finally {
      window.clearTimeout(timeout);
      if (activeRequest.current === request) activeRequest.current = null;
    }
  }, []);

  useEffect(() => {
    let pending: number | undefined;
    const refreshWhenVisible = () => {
      if (document.visibilityState !== 'visible') return;
      window.clearTimeout(pending);
      pending = window.setTimeout(() => void refresh(), 100);
    };
    void refresh();
    const unsubscribe = subscribeAdminDataChanged('poi', refreshWhenVisible);
    document.addEventListener('visibilitychange', refreshWhenVisible);
    window.addEventListener('focus', refreshWhenVisible);
    const poll = window.setInterval(refreshWhenVisible, 30_000);
    return () => {
      unsubscribe();
      document.removeEventListener('visibilitychange', refreshWhenVisible);
      window.removeEventListener('focus', refreshWhenVisible);
      window.clearInterval(poll);
      window.clearTimeout(pending);
      activeRequest.current?.abort();
    };
  }, [refresh]);

  const statusById: ReadonlyMap<string, PoiSubmissionStatus> = useMemo(
    () => new Map(items?.map((item) => [item.id, item.status])),
    [items],
  );
  const markers = useMemo(() => {
    if (!items) return baseMarkers;
    const current = new Map(items.map(({ status: _status, ...marker }) => [marker.id, marker]));
    const merged: Marker[] = [];
    for (const base of baseMarkers) {
      const latest = current.get(base.id);
      if (latest) {
        merged.push({
          ...base,
          ...latest,
          parentMarkerId: latest.parentMarkerId,
          boundRegionMarkerIds: latest.boundRegionMarkerIds,
          iconFileName:
            latest.iconFileName ??
            (base.categoryId === latest.categoryId ? base.iconFileName : undefined),
        });
        current.delete(base.id);
      } else if (
        !base.id.startsWith('poi-local_poi_') ||
        isVisualRoadMarker(base) ||
        getTransitPoiMarkerModes(base).length === 0
      ) {
        // 仅保留静态点与非站点数据，以免从旧地图重新引入已归档或驳回的站点。
        merged.push(base);
      }
    }
    return [...merged, ...current.values()];
  }, [baseMarkers, items]);

  return { markers, refresh, statusById };
}
