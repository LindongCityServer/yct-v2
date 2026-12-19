import { AppShell } from '../../components/app-shell';
import { MapStageLoader } from '../../components/map-stage-loader';
import { getPageMetadata } from '../../lib/site-metadata';
import { readMapTileViewFromSearchParams } from '../../lib/map-tile-coordinates';
import { buildMapSsrTilePlan } from '../../lib/map-ssr-shell';
import { readRuntimeConfig } from '../../lib/runtime-config';
import { peekUnminedMapMetadata } from '../../lib/unmined-map-metadata';

export async function generateMetadata() {
  return getPageMetadata('map');
}

interface MapPageProps {
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * `/map` 的 SSR 壳层。
 *
 * 硬约束：这里只能读运行时配置、同步内存 peek 与 searchParams，**不能** await 任何会出网的
 * 元信息探测。元信息由 instrumentation 启动时后台预热；peek 未命中时只输出 preconnect，
 * 预热完成后的下一次请求再出 3×3 preload，避免冷启动阶段制造 9 个 404。
 */
export default async function MapPage({ searchParams }: MapPageProps) {
  const params = await searchParams;
  const initialView = readMapTileViewFromSearchParams({
    get: (name) => {
      const value = params?.[name];
      return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
    },
  });
  const config = readRuntimeConfig();
  const metadata = config.unminedMapBaseUrl
    ? peekUnminedMapMetadata(config.unminedMapBaseUrl).value
    : null;
  const tilePlan = buildMapSsrTilePlan({
    configuredFormat: config.unminedTileFormat,
    explicitStaticTemplate: config.tileSafeHttpsStaticTemplate,
    metadata,
    unminedMapBaseUrl: config.unminedMapBaseUrl,
    view: initialView,
  });

  return (
    <AppShell active="map" pageTitle="地图探索" pageTitleKey="page.map" variant="map">
      {tilePlan.preconnectOrigin ? (
        <>
          <link rel="preconnect" href={tilePlan.preconnectOrigin} crossOrigin="anonymous" />
          <link rel="dns-prefetch" href={tilePlan.preconnectOrigin} />
        </>
      ) : null}
      {tilePlan.preloadUrls.map((url, index) => (
        <link
          key={url}
          rel="preload"
          as="image"
          href={url}
          fetchPriority={index === 4 ? 'high' : 'auto'}
        />
      ))}
      <MapStageLoader />
    </AppShell>
  );
}
