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

function readFirstParam(
  params: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string | null {
  const value = params?.[name];
  return Array.isArray(value) ? (value[0] ?? null) : (value ?? null);
}

/**
 * `/map` 的 SSR 壳层。
 *
 * 硬约束：这里只能读运行时配置、同步内存 peek 与 searchParams，**不能** await 任何会出网的
 * 元信息探测。元信息由 instrumentation 启动时后台预热；peek 未命中时用较新瓦片源的扩展名
 * 兜底格式，避免把生产静态站回退成 jpeg。
 *
 * 已知取舍：登录用户的地图会在客户端加载标记后重新居中到自己的位置
 * （`map-stage` 的 `currentAccountLocationMarker` 分支），SSR 无法同步得知账号位置，
 * 因此这类访问的首屏 preload 大概率用不上；等账号位置接口本身支持 SSR 时再优化。
 */
export default async function MapPage({ searchParams }: MapPageProps) {
  const params = await searchParams;
  const initialView = readMapTileViewFromSearchParams({
    get: (name) => readFirstParam(params, name),
  });
  const config = readRuntimeConfig();
  const metadata = config.unminedMapBaseUrl
    ? peekUnminedMapMetadata(config.unminedMapBaseUrl).value
    : null;
  // 历史图层（`?hv=`）由版本清单异步决定模板，且视图会按版本覆盖范围收敛；
  // 客户端此时渲染的不是当前静态站瓦片，SSR 预加载当前图层只会全部作废。
  const requestingHistoryLayer = readFirstParam(params, 'hv') !== null;
  const tilePlan = buildMapSsrTilePlan({
    configuredFormat: config.unminedTileFormat,
    explicitStaticTemplate: config.tileSafeHttpsStaticTemplate,
    fallbackTileTemplate: config.tileFreshHttpTemplate,
    metadata,
    preload: !requestingHistoryLayer,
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
