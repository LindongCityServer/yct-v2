import { NextRequest, NextResponse } from 'next/server';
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

export async function GET(request: NextRequest) {
  const config = readRuntimeConfig();
  const items: TileProviderDescriptor[] = [];
  const explicitStaticTemplate = config.tileSafeHttpsStaticTemplate ?? null;
  // 点击重试时绕过 30 秒失败负缓存；普通请求仍按缓存避免连环探测上游。
  const forceProbe = request.nextUrl.searchParams.get('refresh') === '1';
  // uNmINeD 静态站的瓦片扩展名必须跟随站点实际可用的格式：
  // 不能再用“未知格式 → jpeg”兜底，否则只有 webp 的站点会让整层瓦片 404。
  const unminedMetadata = config.unminedMapBaseUrl
    ? await readUnminedMapMetadata(config.unminedMapBaseUrl)
    : null;
  const unminedResolution = config.unminedMapBaseUrl
    ? await resolveUnminedTileImageFormat(config.unminedMapBaseUrl, config.unminedTileFormat, {
        force: forceProbe,
      })
    : null;
  const unminedTileTemplate =
    config.unminedMapBaseUrl && unminedResolution?.format
      ? buildUnminedTileTemplate(config.unminedMapBaseUrl, unminedResolution.format)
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
  // 没有显式静态模板、uNmINeD 三种候选格式又全部探测失败时，必须把降级状态
  // 透传给前端，让 HUD 显示重试入口，而不是继续报 ready 掩盖空白底图。
  const staticTileUnavailable =
    Boolean(config.unminedMapBaseUrl) && !explicitStaticTemplate && !unminedTileTemplate;
  const messages = [
    items.length > 0 ? undefined : '瓦片模板尚未配置。',
    staticTileUnavailable
      ? '底图瓦片格式探测失败（webp / jpeg / png 均不可用），请点击重试。'
      : undefined,
    unminedResolution?.source === 'last-success'
      ? `底图格式探测失败，已沿用上次成功的 ${unminedResolution.format}。`
      : undefined,
    historyConfig.issues.length > 0
      ? `历史瓦片配置有 ${historyConfig.issues.length} 项无效，已忽略。`
      : undefined,
  ].filter((message): message is string => Boolean(message));
  const response: MapTileProvidersResponse = {
    meta: createApiMeta(
      staticTileUnavailable ? 'unavailable' : items.length > 0 ? 'ready' : 'not_configured',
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
