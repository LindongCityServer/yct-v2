import { preload } from 'react-dom';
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

  // 统一走 React 的 preload，避免 React 19 自动提升与手写 <link> 叠加成两份。
  // 不设置高优先级：React 会把高优先级图片改写成 HTTP Link 头，导致 HTML 只剩 8 张。
  tilePlan.preloadUrls.forEach((url) => {
    preload(url, { as: 'image' });
  });

  return (
    <AppShell active="map" pageTitle="地图探索" pageTitleKey="page.map" variant="map">
      {tilePlan.preconnectOrigin ? (
        <>
          {/* 瓦片由 `new Image()` 以 no-cors（默认带 credentials）加载；preconnect 不带 crossOrigin
              才与连接池的凭据模式一致。生产环境是否实际复用连接仍待现场抓包确认。 */}
          <link rel="preconnect" href={tilePlan.preconnectOrigin} />
          <link rel="dns-prefetch" href={tilePlan.preconnectOrigin} />
        </>
      ) : null}
      <MapStageLoader />
    </AppShell>
  );
}
