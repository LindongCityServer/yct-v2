import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { buildSearchResults } from '../../apps/web/lib/client-search.ts';
import { getLocalizedFaqContent } from '../../apps/web/lib/faq-translations.ts';
import { filterMapMarkers } from '../../apps/web/lib/map-marker-search.ts';

const webRoot = join(import.meta.dirname, '..', '..', 'apps', 'web');
const searchPageSource = await readFile(
  join(webRoot, 'components', 'search-page-client.tsx'),
  'utf8',
);
const layoutStyles = await readFile(join(webRoot, 'app', 'styles', '20-layout.css'), 'utf8');

function createMarkers(count) {
  const categoryIds = ['bus-stop', 'metro-station', 'park', 'shop'];
  return Array.from({ length: count }, (_, index) => ({
    id: `marker-${index}`,
    label: `${index % 7 === 0 ? '临东地铁站' : '测试地点'}${index}`,
    categoryId: categoryIds[index % categoryIds.length],
    description: '示例描述'.repeat(3),
    href: `/map?poi=marker-${index}`,
    address: '临东市示例路',
    localizedLabels: { en: `Place ${index}`, 'zh-Hant': `地點${index}` },
    facilities: [{ symbolIcon: 'info', description: '示例设施' }],
  }));
}

function medianOfFive(run) {
  const samples = Array.from({ length: 5 }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  }).sort((left, right) => left - right);
  return samples[2];
}

test('5000 个地点的模糊过滤保持在单帧预算内', () => {
  const markers = createMarkers(5000);
  const elapsed = medianOfFive(() => filterMapMarkers(markers, '地铁'));
  assert.ok(elapsed < 100, `filterMapMarkers 5000 条耗时 ${elapsed.toFixed(1)}ms，超出 100ms 预算`);
});

test('5000 个地点的搜索结果组装保持在预算内', () => {
  const markers = createMarkers(5000);
  const faqContent = getLocalizedFaqContent('zh-CN');
  const elapsed = medianOfFive(() =>
    buildSearchResults({
      operations: [],
      serviceGroups: [],
      markers,
      faqContent,
      query: '地铁',
    }),
  );
  assert.ok(
    elapsed < 150,
    `buildSearchResults 5000 条耗时 ${elapsed.toFixed(1)}ms，超出 150ms 预算`,
  );
});

test('搜索页按批渲染地点结果，而不是一次挂载全部命中项', () => {
  assert.match(searchPageSource, /const poiRenderBatch = \d+/);
  assert.match(searchPageSource, /poiResults\.slice\(0, visiblePoiCount\)/);
  assert.match(searchPageSource, /new IntersectionObserver/);
});

test('搜索页为结果区预留高度并跳过离屏分组布局', () => {
  assert.match(layoutStyles, /\.search-page-stack \.search-results-panel \{[^}]*min-height:/);
  assert.match(layoutStyles, /\.search-page-stack \.search-result-groups \{[^}]*min-height:/);
  assert.match(layoutStyles, /\.search-result-group \{[^}]*content-visibility: auto;/);
});
