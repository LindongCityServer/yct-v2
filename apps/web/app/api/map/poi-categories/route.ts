import { NextResponse } from 'next/server';
import type { ApiListResponse, PoiCategory } from '@yct/contracts';
import {
  createCachedJsonResponse,
  mapPoiCategoryCacheControl,
  unavailableCacheControl,
} from '../../../../lib/api-json-response';
import { createApiMeta } from '../../../../lib/api-meta';
import { readPoiCategories } from '../../../../lib/poi-categories';
import { readRuntimeConfig } from '../../../../lib/runtime-config';

interface PoiCategoryListResponse extends ApiListResponse<PoiCategory> {
  iconBaseUrl: string;
}

export async function GET(request: Request) {
  const config = readRuntimeConfig();
  let items: PoiCategory[];
  try {
    items = await readPoiCategories();
  } catch (error) {
    return NextResponse.json(
      {
        meta: createApiMeta(
          'unavailable',
          error instanceof Error ? error.message : 'POI 分类源暂不可用。',
        ),
        items: [],
        iconBaseUrl: config.unminedMapBaseUrl,
      } satisfies PoiCategoryListResponse,
      { status: 502, headers: { 'Cache-Control': unavailableCacheControl } },
    );
  }

  const response: PoiCategoryListResponse = {
    meta: createApiMeta(
      items.length > 0 ? 'ready' : 'not_configured',
      items.length > 0 ? undefined : 'POI 图标候选尚未配置，且旧地图静态标记中没有可用图标。',
    ),
    items,
    iconBaseUrl: config.unminedMapBaseUrl,
  };

  // 分类数据变化很少：允许较长缓存，避免每次进入地图都重新计算。
  return createCachedJsonResponse(request, response, {
    cacheControl: mapPoiCategoryCacheControl,
  });
}
