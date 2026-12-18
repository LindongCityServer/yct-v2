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

test('/api/v1/public 维持现有豁免，不在本表写缓存头', () => {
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
  'proxy.ts 已接入策略表（解除占用后设置 YCT_REQUIRE_PROXY_CACHE_POLICY=1）',
  {
    skip: !requireProxyIntegration,
  },
  () => {
    const source = readFileSync(new URL('../../apps/web/proxy.ts', import.meta.url), 'utf8');
    assert.match(source, /from '\.\/lib\/api-cache-policy'/u);
    assert.match(source, /resolveApiCachePolicy\(/u);
  },
);

function readCacheDirective(cacheControl: string, name: string): number | undefined {
  const match = new RegExp(`(?:^|,\\s*)${name}=(\\d+)`, 'u').exec(cacheControl);
  return match ? Number(match[1]) : undefined;
}
