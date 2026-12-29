/**
 * API 缓存策略目标表（尚未接入运行时）。
 *
 * 当前 `proxy.ts` 与公开 Route Handler 仍可能使用旧值，本表不是已经生效的唯一事实源；
 * 已知漂移与收敛 PR 见 `docs/API_CACHE_POLICY_PLAN.md` 的「当前已知漂移」。
 *
 * - `proxy.ts` 接入本表后只对 `private-no-store` 路径写 no-store；公开只读路径不再被覆盖。
 * - 公开 Route Handler 接入后通过本表写入 `Cache-Control`，避免每个文件各写一份字符串。
 * - `scripts/generate-nginx-cache-policy.mjs` 从本表生成 nginx 公开 JSON gzip 白名单。
 *
 * 数据新鲜度：产品已确认缓存最多容忍 1 天旧数据，所有 max-age / s-maxage /
 * stale-while-revalidate 都不得超过 MAX_API_CACHE_SECONDS。
 */

export const MAX_API_CACHE_SECONDS = 86_400;

/**
 * 策略语义（与 docs/API_CACHE_POLICY_PLAN.md 的「策略语义」一致）：
 * - `private-no-store`：私有、写操作、实时、随机、用户态；proxy 写 no-store。
 * - `public-cacheable`：公开只读；Route Handler 按表写 Cache-Control。
 * - `route-controlled`：公开但按资源状态决定；proxy 不写，Route Handler 自写。
 * - `pass-through`：不接管，不写缓存头。
 */
export type ApiCachePolicy =
  'private-no-store' | 'public-cacheable' | 'route-controlled' | 'pass-through';

export interface ApiCachePolicyEntry {
  /** 应用内路径，不含部署 basePath。 */
  readonly path: string;
  readonly policy: ApiCachePolicy;
  /** 仅 `public-cacheable` 使用。 */
  readonly cacheControl?: string;
  /** 是否进入 nginx 公开 JSON gzip 白名单。 */
  readonly gzip?: boolean;
  /** 生成脚本与测试用于区分 JSON / 二进制资源。 */
  readonly contentType?: 'json' | 'image';
}

/**
 * 公开只读接口及公共 API 的目标策略。
 * 未列出的 `/api/*` 一律按 `private-no-store` 处理。
 */
export const apiCachePolicies: readonly ApiCachePolicyEntry[] = [
  // 地图：发布型只读数据
  {
    path: '/api/map/markers',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
  },
  {
    path: '/api/map/administrative-areas',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
  },
  {
    path: '/api/map/poi-categories',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
  },
  {
    path: '/api/map/tile-providers',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
  },
  {
    path: '/api/map/spatial-profile',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
  },
  {
    path: '/api/map/unmined-regions',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=300, stale-while-revalidate=3600',
  },
  // 瓦片代理由路由按请求分支写头：当前瓦片 300s；version 历史瓦片 1 年 immutable + ETag。
  // 两者都归 route-controlled，proxy 不写，避免把历史瓦片降到 300s。
  {
    path: '/api/map/tile-proxy',
    policy: 'route-controlled',
    contentType: 'image',
  },

  // 公交：实时与发布型只读数据
  {
    path: '/api/transit/overview',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=30, s-maxage=60, stale-while-revalidate=120',
  },
  {
    path: '/api/transit/legacy-overview',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
  },
  {
    path: '/api/transit/network-health',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
  },
  {
    path: '/api/transit/station-details',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
  },
  {
    path: '/api/transit/service-notices',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
  },
  {
    path: '/api/transit/mode-profiles',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
  },
  {
    path: '/api/transit/screen',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=30, s-maxage=60, stale-while-revalidate=120',
  },

  // 出行
  {
    path: '/api/travel/schedules',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=30, s-maxage=60, stale-while-revalidate=120',
  },
  {
    path: '/api/travel/journeys',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=30, s-maxage=60, stale-while-revalidate=120',
  },
  // 浏览器最坏 1h+12h=13h、共享缓存最坏 12h+12h=24h，合计不超过 1 天。
  {
    path: '/api/travel/holiday-calendars',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=3600, s-maxage=43200, stale-while-revalidate=43200',
  },

  // 服务目录与公开运营内容
  {
    path: '/api/services/entries',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
  },
  {
    path: '/api/operations/feed',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
  },
  {
    path: '/api/operations/legacy-assets',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
  },

  // 站内搜索与引导配置
  {
    path: '/api/search/wiki',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=60, s-maxage=300, stale-while-revalidate=600',
  },
  {
    path: '/api/settings/bootstrap',
    policy: 'public-cacheable',
    contentType: 'json',
    gzip: true,
    cacheControl: 'public, max-age=300, s-maxage=900, stale-while-revalidate=3600',
  },

  // 公开静态 / 二进制资源：缓存头由路由写入，nginx 不做 JSON gzip
  // 占位图按访问者分支：匿名公开占位 300s must-revalidate；管理员预览投稿图片
  // 返回 private, no-store；404 为 no-store。proxy 不写，避免把私有响应改写成 public。
  {
    path: '/api/image-placeholder',
    policy: 'route-controlled',
    contentType: 'image',
  },
  // 投稿图片按发布态由路由写头（#163）：已发布公开引用 1 年 immutable；
  // 管理员预览 private, no-store；其余 404 + no-store（fail closed）。
  {
    path: '/api/map/poi-submission-images',
    policy: 'route-controlled',
    contentType: 'image',
  },
  {
    path: '/api/material-symbols',
    policy: 'public-cacheable',
    contentType: 'image',
    cacheControl: 'public, max-age=300, stale-while-revalidate=3600',
  },
  // 图标路径本身稳定；按 1 天新鲜度上限缓存，不再使用 1 年 immutable。
  {
    path: '/api/map/poi-icons',
    policy: 'public-cacheable',
    contentType: 'image',
    cacheControl: 'public, max-age=86400, immutable',
  },
  {
    path: '/api/map/marker-icons',
    policy: 'public-cacheable',
    contentType: 'image',
    cacheControl: 'public, max-age=86400, immutable',
  },

  // 公共 API 由 proxy.ts 现有豁免逻辑放行；缓存由 lib/public-api.ts 自写
  //（默认 30s，按路由 15/30/60/300/3600）。此处仅登记 nginx gzip 前缀。
  {
    path: '/api/v1/public',
    policy: 'pass-through',
    contentType: 'json',
    gzip: true,
  },
];

/**
 * 私有、写操作、实时或一次性接口前缀。优先级高于公开表。
 */
export const alwaysNoStoreApiPrefixes: readonly string[] = [
  // 身份与会话
  '/api/account',
  '/api/auth',
  // 管理后台
  '/api/admin',
  // 内部任务与回调
  '/api/internal',
  '/api/analytics',
  // 用户内容与素材
  '/api/materials',
  '/api/map/poi-submissions',
  '/api/map/share-links',
  // 助手与机器人
  '/api/assistant',
  '/api/mcp',
  '/api/qq-bot',
  '/api/telegraph',
  // 实时位置与导航
  '/api/map/player-locations',
  '/api/map/navigation',
  '/api/map/navigation-plan',
  // 交易与票务
  '/api/travel/ticketing',
  // 运维与告警
  '/api/health',
  '/api/readiness',
  '/api/operations/server-status',
  '/api/operations/reminders',
  '/api/operations/poi-messages',
  '/api/operations/validate-content',
  '/api/operations/legacy-wordpress',
  // 随机 / 一次性输出
  '/api/map/random-poi',
  // 全局主题计划
  '/api/theme',
  // 尚未纳入公开策略的查询接口
  '/api/metro',
];

export function resolveApiCachePolicy(pathname: string, method: string): ApiCachePolicy {
  if (method !== 'GET' && method !== 'HEAD') {
    return 'private-no-store';
  }

  const normalizedPathname = normalizeApiPathname(pathname);
  if (!normalizedPathname.startsWith('/api/')) {
    return 'pass-through';
  }

  if (isPathWithin(normalizedPathname, '/api/v1/public')) {
    return 'pass-through';
  }

  if (alwaysNoStoreApiPrefixes.some((prefix) => isPathWithin(normalizedPathname, prefix))) {
    return 'private-no-store';
  }

  const entry = apiCachePolicies.find((policy) => isPathWithin(normalizedPathname, policy.path));
  return entry?.policy ?? 'private-no-store';
}

export function resolveApiCacheControl(pathname: string): string | undefined {
  const normalizedPathname = normalizeApiPathname(pathname);
  const entry = apiCachePolicies.find(
    (policy) =>
      policy.policy === 'public-cacheable' &&
      typeof policy.cacheControl === 'string' &&
      isPathWithin(normalizedPathname, policy.path),
  );
  return entry?.cacheControl;
}

/**
 * nginx gzip 白名单：只包含公开只读 JSON 前缀，不包含二进制资源与任何私有前缀。
 */
export function listNginxGzipApiPrefixes(): string[] {
  return apiCachePolicies
    .filter((policy) => policy.gzip === true && policy.contentType === 'json')
    .map((policy) => policy.path);
}

function normalizeApiPathname(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith('/')) {
    return pathname.replace(/\/+$/u, '');
  }
  return pathname;
}

function isPathWithin(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}
