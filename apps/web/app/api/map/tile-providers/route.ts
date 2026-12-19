import { NextResponse } from 'next/server';
import type {
  MapTileProvidersResponse,
  TileProviderDescriptor,
  TileZoomRange,
} from '@yct/contracts';
import { tileProviderConfigSchema } from '@yct/schemas';
import { createApiMeta } from '../../../../lib/api-meta';
import {
  parseMapHistoryVersions,
  toMapHistoryVersionDescriptor,
} from '../../../../lib/map-history';
import {
  buildMapTileProxyTemplate,
  buildUnminedTileTemplate,
  resolveUnminedBaseUrl,
} from '../../../../lib/map-tile-templates';
import {
  readUnminedMapMetadata,
  resolveUnminedTileImageFormat,
  zoomRangeFromMetadata,
} from '../../../../lib/unmined-map-metadata';
import { readRuntimeConfig } from '../../../../lib/runtime-config';

export async function GET() {
  const config = readRuntimeConfig();
  const items: TileProviderDescriptor[] = [];
  const explicitStaticTemplate = config.tileSafeHttpsStaticTemplate ?? null;
  // uNmINeD 静态站的瓦片扩展名必须跟随它自己的 imageFormat：
  // 站点改成 webp 导出后仍写死 .jpeg，会让整层瓦片 404、地图全空。
  const unminedMetadata = config.unminedMapBaseUrl
    ? await readUnminedMapMetadata(config.unminedMapBaseUrl)
    : null;
  const unminedFormat = await resolveUnminedTileImageFormat({
    baseUrl: config.unminedMapBaseUrl,
    configured: config.unminedTileFormat,
    hintTemplate: config.tileFreshHttpTemplate,
    metadata: unminedMetadata,
  });
  const unminedTileTemplate = config.unminedMapBaseUrl
    ? buildUnminedTileTemplate(config.unminedMapBaseUrl, unminedFormat)
    : null;
  const staticTileTemplate = explicitStaticTemplate ?? unminedTileTemplate;
  const [staticZoomRange, freshZoomRange] = await Promise.all([
    // 显式模板以它自己的站点为准；未显式配置时直接复用上面已读到的元信息。
    explicitStaticTemplate
      ? readUnminedZoomRange(explicitStaticTemplate)
      : zoomRangeFromMetadata(unminedMetadata),
    config.tileFreshHttpTemplate ? readUnminedZoomRange(config.tileFreshHttpTemplate) : undefined,
  ]);

  if (explicitStaticTemplate) {
    const provider = tileProviderConfigSchema.parse({
      id: 'lindong-safe-https-static',
      name: '临东 HTTPS 静态瓦片',
      sourceKind: 'safe-https-static',
      tileTemplate: explicitStaticTemplate,
    });

    items.push({
      ...provider,
      freshness: {
        note: '该源无混合内容风险，但可能不反映最新地图状态。',
      },
      zoomRange: staticZoomRange,
    });
  }

  if (!explicitStaticTemplate && config.unminedMapBaseUrl && unminedTileTemplate) {
    const provider = tileProviderConfigSchema.parse({
      id: 'lindong-unmined-static',
      name: '临东 uNmINeD 静态瓦片',
      sourceKind: 'safe-https-static',
      tileTemplate: unminedTileTemplate,
      attribution: 'uNmINeD / 临东市服务器',
    });

    items.push({
      ...provider,
      freshness: {
        note: '该源来自 map.shangxiaoguan.top 的 HTTPS 静态地图，后续需接入 uNmINeD 坐标转换后完整渲染。',
      },
      zoomRange: staticZoomRange,
    });
  }

  if (config.tileFreshHttpTemplate) {
    const provider = tileProviderConfigSchema.parse({
      id: 'lindong-fresh-http',
      name: '临东较新瓦片',
      sourceKind: 'proxied',
      tileTemplate: buildMapTileProxyTemplate('fresh-http'),
    });

    items.push({
      ...provider,
      freshness: {
        note: '该源较新，已通过 YCT 后端代理同源加载以避免 HTTPS 混合内容风险。',
      },
      zoomRange: freshZoomRange,
    });
  }

  const historyConfig = parseMapHistoryVersions(config.tileHistoryVersions);
  const history = historyConfig.versions.map(toMapHistoryVersionDescriptor);
  const messages = [
    items.length > 0 ? undefined : '瓦片模板尚未配置。',
    historyConfig.issues.length > 0
      ? `历史瓦片配置有 ${historyConfig.issues.length} 项无效，已忽略。`
      : undefined,
  ].filter((message): message is string => Boolean(message));
  const response: MapTileProvidersResponse = {
    meta: createApiMeta(
      items.length > 0 ? 'ready' : 'not_configured',
      messages.length > 0 ? messages.join(' ') : undefined,
    ),
    items,
    history,
  };

  return NextResponse.json(response);
}

/** 从瓦片模板推导 uNmINeD 静态站根地址，读取其声明的缩放层级范围。 */
async function readUnminedZoomRange(tileTemplate: string): Promise<TileZoomRange | undefined> {
  const baseUrl = resolveUnminedBaseUrl(tileTemplate);
  if (!baseUrl) {
    return undefined;
  }

  return zoomRangeFromMetadata(await readUnminedMapMetadata(baseUrl));
}
