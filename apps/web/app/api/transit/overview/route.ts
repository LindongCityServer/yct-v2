import { NextResponse } from 'next/server';
import {
  buildEntityTranslationMap,
  entityTranslationKey,
  listEntityTranslations,
} from '../../../../lib/entity-translation-store';
import {
  readMapTransitRealtimeOverview,
  readTransitRealtimeOverview,
} from '../../../../lib/transit-data';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  // 地图页需要看到未开通线路（灰色虚线），其它调用方仍保持只返回已运营线路。
  const includePlanned = new URL(request.url).searchParams.get('includePlanned') === '1';
  const [overview, translations] = await Promise.all([
    includePlanned ? readMapTransitRealtimeOverview() : readTransitRealtimeOverview(),
    listEntityTranslations(),
  ]);
  const translationMap = buildEntityTranslationMap(translations);
  return NextResponse.json({
    ...overview,
    lines: overview.lines.map((line) => ({
      ...line,
      localizedName: translationMap.get(entityTranslationKey('transit_line', line.id)),
      stationStops: line.stationStops.map((stop) => ({
        ...stop,
        localizedStationName: stop.stationSourceId
          ? translationMap.get(entityTranslationKey('transit_station', stop.stationSourceId))
          : undefined,
      })),
    })),
  });
}
