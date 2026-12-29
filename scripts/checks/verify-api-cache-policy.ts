import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  MAX_API_CACHE_SECONDS,
  alwaysNoStoreApiPrefixes,
  apiCachePolicies,
  listNginxGzipApiPrefixes,
  resolveApiCacheControl,
  resolveApiCachePolicy,
} from '../../apps/web/lib/api-cache-policy';
import { readProxyCacheControl } from '../../apps/web/lib/api-cache-policy-proxy-probe';
import { createHistoryTileHeaders } from '../../apps/web/lib/map-history';

const publicEntries = apiCachePolicies.filter((entry) => entry.policy === 'public-cacheable');
const requireProxyIntegration = process.env.YCT_REQUIRE_PROXY_CACHE_POLICY === '1';

test('策略表路径不重复，公开项不会被私有前缀遮蔽', () => {
  const paths = apiCachePolicies.map((entry) => entry.path);
  assert.equal(new Set(paths).size, paths.length, '策略表存在重复路径');

  for (const entry of publicEntries) {
    assert.ok(
      !alwaysNoStoreApiPrefixes.some(
        (prefix) => entry.path === prefix || entry.path.startsWith(`${prefix}/`),
      ),
      `${entry.path} 被私有前缀遮蔽`,
    );
  }
});

test('策略名只用四种，非 public-cacheable 不写缓存头', () => {
  const allowed = new Set([
    'private-no-store',
    'public-cacheable',
    'route-controlled',
    'pass-through',
  ]);

  for (const entry of apiCachePolicies) {
    assert.ok(allowed.has(entry.policy), `${entry.path} 的策略名 ${entry.policy} 不在四种之内`);
    if (entry.policy === 'public-cacheable') {
      assert.ok(entry.cacheControl, `${entry.path} 缺少 cacheControl`);
    } else {
      assert.equal(
        entry.cacheControl,
        undefined,
        `${entry.path} 非 public-cacheable 不应写 cacheControl`,
      );
    }
  }

  for (const prefix of alwaysNoStoreApiPrefixes) {
    assert.equal(resolveApiCachePolicy(prefix, 'GET'), 'private-no-store', prefix);
    assert.equal(resolveApiCacheControl(prefix), undefined, prefix);
  }
});

test('公开 GET/HEAD 命中 public-cacheable 且带目标 Cache-Control', () => {
  for (const entry of publicEntries) {
    assert.equal(resolveApiCachePolicy(entry.path, 'GET'), 'public-cacheable', entry.path);
    assert.equal(
      resolveApiCachePolicy(`${entry.path}/child`, 'GET'),
      'public-cacheable',
      entry.path,
    );
    assert.equal(resolveApiCachePolicy(entry.path, 'HEAD'), 'public-cacheable', entry.path);
    assert.ok(entry.cacheControl, `${entry.path} 缺少 cacheControl`);
    assert.equal(resolveApiCacheControl(entry.path), entry.cacheControl, entry.path);
  }
});

test('写操作一律 private-no-store', () => {
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.equal(resolveApiCachePolicy('/api/map/markers', method), 'private-no-store', method);
    assert.equal(
      resolveApiCachePolicy('/api/v1/public/map/markers', method),
      'private-no-store',
      method,
    );
  }
});

test('私有前缀保持 private-no-store，且不写公开缓存头', () => {
  for (const prefix of alwaysNoStoreApiPrefixes) {
    assert.equal(resolveApiCachePolicy(prefix, 'GET'), 'private-no-store', prefix);
    assert.equal(resolveApiCachePolicy(`${prefix}/example`, 'GET'), 'private-no-store', prefix);
    assert.equal(resolveApiCacheControl(prefix), undefined, prefix);
  }
});

test('投稿图片、占位图、瓦片代理由路由按状态写头，策略表不替它们定值', () => {
  // #163 已把投稿图片改为 route-controlled：已发布公开引用 1 年 immutable，
  // 管理员预览 private, no-store，其余 404 + no-store。
  for (const fileName of [
    'abc.png',
    'abc.jpg',
    'abc.jpeg',
    'abc.gif',
    'abc.webp',
    'abc.avif',
    'abc.svg',
    'abc.json',
  ]) {
    const pathname = `/api/map/poi-submission-images/${fileName}`;
    assert.equal(resolveApiCachePolicy(pathname, 'GET'), 'route-controlled', pathname);
    assert.equal(resolveApiCacheControl(pathname), undefined, pathname);
  }

  // 占位图有管理员预览的 private 分支，不能按公开值统一改写。
  assert.equal(resolveApiCachePolicy('/api/image-placeholder', 'GET'), 'route-controlled');
  assert.equal(resolveApiCacheControl('/api/image-placeholder'), undefined);

  // 瓦片代理当前瓦片 300s、version 历史瓦片 1 年 immutable，二者都由路由决定。
  assert.equal(resolveApiCachePolicy('/api/map/tile-proxy', 'GET'), 'route-controlled');
  assert.equal(resolveApiCacheControl('/api/map/tile-proxy'), undefined);
});

test('version 历史瓦片保持 1 年 immutable，不被策略表降到 300s', () => {
  const headers = createHistoryTileHeaders('2024-q1', { contentType: 'image/png' });
  assert.equal(headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
  assert.equal(resolveApiCacheControl('/api/map/tile-proxy'), undefined);
});

test('/api/v1/public 维持现有豁免，proxy 不写头（路由自写 30s）', () => {
  assert.equal(resolveApiCachePolicy('/api/v1/public', 'GET'), 'pass-through');
  assert.equal(resolveApiCachePolicy('/api/v1/public/map/markers', 'GET'), 'pass-through');
  assert.equal(resolveApiCacheControl('/api/v1/public/map/markers'), undefined);
});

test('未知 /api 路径默认保守，非 API 路径不写缓存头', () => {
  assert.equal(resolveApiCachePolicy('/api/unknown', 'GET'), 'private-no-store');
  assert.equal(resolveApiCachePolicy('/api/unknown/nested', 'GET'), 'private-no-store');
  assert.equal(resolveApiCachePolicy('/map', 'GET'), 'pass-through');
  assert.equal(resolveApiCachePolicy('/', 'GET'), 'pass-through');
});

test('公开缓存新鲜度不超过 1 天', () => {
  for (const entry of publicEntries) {
    const cacheControl = entry.cacheControl ?? '';
    assert.match(cacheControl, /^public\b/u, entry.path);
    assert.doesNotMatch(cacheControl, /private|no-store/iu, entry.path);

    for (const directive of ['max-age', 's-maxage', 'stale-while-revalidate']) {
      const seconds = readCacheDirective(cacheControl, directive);
      if (seconds !== undefined) {
        assert.ok(
          seconds <= MAX_API_CACHE_SECONDS,
          `${entry.path} 的 ${directive}=${seconds} 超过 ${MAX_API_CACHE_SECONDS}s`,
        );
      }
    }
  }
});

test('公开缓存的最坏陈旧窗口不超过 1 天（浏览器与共享缓存分别计算）', () => {
  for (const entry of publicEntries) {
    const cacheControl = entry.cacheControl ?? '';
    const maxAge = readCacheDirective(cacheControl, 'max-age') ?? 0;
    const sMaxAge = readCacheDirective(cacheControl, 's-maxage') ?? maxAge;
    const staleWhileRevalidate = readCacheDirective(cacheControl, 'stale-while-revalidate') ?? 0;

    assert.ok(
      maxAge + staleWhileRevalidate <= MAX_API_CACHE_SECONDS,
      `${entry.path} 浏览器最坏 ${maxAge + staleWhileRevalidate}s 超过 ${MAX_API_CACHE_SECONDS}s`,
    );
    assert.ok(
      sMaxAge + staleWhileRevalidate <= MAX_API_CACHE_SECONDS,
      `${entry.path} 共享缓存最坏 ${sMaxAge + staleWhileRevalidate}s 超过 ${MAX_API_CACHE_SECONDS}s`,
    );
  }
});

test('nginx gzip 白名单只包含公开 JSON 前缀', () => {
  const prefixes = listNginxGzipApiPrefixes();
  assert.ok(prefixes.includes('/api/map/markers'));
  assert.ok(prefixes.includes('/api/search/wiki'));
  assert.ok(prefixes.includes('/api/v1/public'));
  assert.ok(!prefixes.includes('/api/map/tile-proxy'), '二进制瓦片不应进入 JSON gzip 白名单');
  assert.ok(!prefixes.includes('/api/image-placeholder'), '占位图不应进入 JSON gzip 白名单');
  assert.ok(!prefixes.includes('/api/material-symbols'), '图标不应进入 JSON gzip 白名单');

  for (const prefix of prefixes) {
    const entry = apiCachePolicies.find((policy) => policy.path === prefix);
    assert.equal(entry?.contentType, 'json', `${prefix} 不是 JSON 前缀`);
    assert.ok(
      resolveApiCachePolicy(prefix, 'GET') === 'public-cacheable' ||
        resolveApiCachePolicy(prefix, 'GET') === 'pass-through',
      `${prefix} 不是公开路径`,
    );
  }

  for (const privatePrefix of alwaysNoStoreApiPrefixes) {
    assert.ok(
      !prefixes.some(
        (prefix) => prefix === privatePrefix || prefix.startsWith(`${privatePrefix}/`),
      ),
      `${privatePrefix} 不应进入 gzip 白名单`,
    );
  }
});

test(
  'proxy.ts 实际行为与策略表一致（解除占用后设置 YCT_REQUIRE_PROXY_CACHE_POLICY=1）',
  {
    skip: !requireProxyIntegration,
  },
  () => {
    // #163 之后投稿图片由路由按发布态写头；proxy 不得再写 no-store 覆盖公开引用。
    assert.ok(
      !readProxyCacheControl('GET', '/api/map/poi-submission-images/abc.png')?.includes('no-store'),
      'proxy.ts 仍对投稿图片写 no-store',
    );
    assert.match(
      readProxyCacheControl('GET', '/api/admin/overview') ?? '',
      /no-store/u,
      '私有 GET 没有 no-store',
    );
    assert.match(
      readProxyCacheControl('POST', '/api/map/markers') ?? '',
      /no-store/u,
      '公开路径的 POST 没有 no-store',
    );
    assert.ok(
      !readProxyCacheControl('GET', '/api/map/markers')?.includes('no-store'),
      '公开 GET 仍被 proxy.ts 写成 no-store',
    );
    assert.ok(
      !readProxyCacheControl('HEAD', '/api/map/markers')?.includes('no-store'),
      '公开 HEAD 仍被 proxy.ts 写成 no-store',
    );
    assert.ok(
      !readProxyCacheControl('GET', '/api/v1/public/map/markers')?.includes('no-store'),
      '/api/v1/public 被错误写成 no-store',
    );
  },
);

test(
  'proxy.ts 不保留第二份公开路径列表（解除占用后设置 YCT_REQUIRE_PROXY_CACHE_POLICY=1）',
  {
    skip: !requireProxyIntegration,
  },
  () => {
    const source = readFileSync(new URL('../../apps/web/proxy.ts', import.meta.url), 'utf8');
    assert.match(source, /resolveApiCachePolicy\(/u);
    assert.ok(
      !/publiclyCacheableApiPaths/u.test(source),
      'proxy.ts 仍有 #131 的硬编码公开路径集合',
    );
    assert.ok(
      !/['"]\/api\/(?:map\/markers|map\/poi-categories|travel\/schedules)['"]/u.test(source),
      'proxy.ts 仍有硬编码公开路径',
    );
  },
);

function readCacheDirective(cacheControl: string, name: string): number | undefined {
  const match = new RegExp(`(?:^|,\\s*)${name}=(\\d+)`, 'u').exec(cacheControl);
  return match ? Number(match[1]) : undefined;
}
