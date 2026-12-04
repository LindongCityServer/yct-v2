import assert from 'node:assert/strict';
import test from 'node:test';
import {
  qiuwenMetroPageMatchesCity,
  loadQiuwenSubjectMedia,
  clearRailwayCache,
} from '../src/railway.mjs';

test('同名人民广场百科页必须证明城市归属与轨道车站类型', () => {
  for (const city of ['长春', '大连', '上海']) {
    const page = {
      title: '人民广场站',
      extract: `人民广场站是位于${city}市的地铁车站。`,
      categories: [],
    };
    for (const requested of ['长春', '大连', '上海'])
      assert.equal(qiuwenMetroPageMatchesCity(page, requested), city === requested);
  }
  assert.equal(
    qiuwenMetroPageMatchesCity({ title: '人民广场站', extract: '某车站。' }, '长春'),
    false,
  );
  assert.equal(
    qiuwenMetroPageMatchesCity({ title: '人民广场', extract: '长春市的城市广场。' }, '长春'),
    false,
  );
  assert.equal(
    qiuwenMetroPageMatchesCity(
      { title: '人民广场站（大连市）', extract: '大连地铁站，附近有前往长春的列车。' },
      '长春',
    ),
    false,
  );
  assert.equal(
    qiuwenMetroPageMatchesCity({ title: '人民广场站（长春市）', extract: '地铁车站。' }, '长春'),
    true,
  );
});

test('拒绝提到地铁接驳的国铁沈阳站，接受沈阳站站实体', () => {
  assert.equal(
    qiuwenMetroPageMatchesCity(
      {
        title: '沈阳站',
        extract: '沈阳站为中国铁路沈阳局集团管辖的特等站。站内可换乘沈阳地铁1号线。',
        categories: [{ title: 'Category:沈阳市铁路车站' }],
      },
      '沈阳',
    ),
    false,
  );
  assert.equal(
    qiuwenMetroPageMatchesCity(
      {
        title: '沈阳站站',
        extract:
          '沈阳站站位于辽宁省沈阳市和平区，是沈阳地铁1号线的车站，于2010年9月27日启用，名称来自国铁沈阳站。',
        categories: [{ title: 'Category:沈阳地铁1号线车站' }],
      },
      '沈阳',
    ),
    true,
  );
  assert.equal(
    qiuwenMetroPageMatchesCity(
      { title: '人民广场站（上海）', extract: '上海地铁站，可以换乘前往北京的列车。' },
      '北京',
    ),
    false,
  );
});

test('地铁沈阳站先查沈阳站站，拒绝国铁条目后不下载国铁图片', async () => {
  clearRailwayCache();
  const requests = [];
  const media = await loadQiuwenSubjectMedia({
    name: '沈阳站',
    city: '沈阳',
    config: { railway: { stationMedia: true, qiuwenBase: 'https://shenyang.test' } },
    fetchImpl: async (raw) => {
      const url = new URL(raw);
      requests.push(url);
      if (url.searchParams.get('list') === 'search')
        return { ok: true, json: async () => ({ query: { search: [{ title: '沈阳站' }] } }) };
      return {
        ok: true,
        json: async () => ({
          query: {
            pages: [
              {
                title: '沈阳站',
                extract: '沈阳站为中国铁路沈阳局集团管辖的特等站。可换乘沈阳地铁1号线。',
                pageimage: 'national-railway.jpg',
              },
            ],
          },
        }),
      };
    },
  });
  assert.equal(media, null);
  assert.match(requests[0].searchParams.get('titles'), /^沈阳站站/u);
  assert.ok(
    !requests.some(
      (url) =>
        url.searchParams.get('prop') === 'imageinfo' ||
        url.searchParams.get('generator') === 'images',
    ),
  );
});

test('同进程交替查询跨城同名站不得共用实际照片缓存', async () => {
  clearRailwayCache();
  const seen = [];
  const fetchImpl = async (raw) => {
    const url = new URL(raw);
    if (url.hostname === 'images.test') {
      seen.push(url.pathname);
      return {
        ok: true,
        headers: { get: () => 'image/jpeg' },
        arrayBuffer: async () => Buffer.from(url.pathname),
      };
    }
    const title = url.searchParams.get('titles') || '';
    const city = ['长春', '大连', '上海'].find((x) => title.includes(x));
    let pages = [];
    if (url.searchParams.get('generator') === 'images')
      pages = [
        {
          title: `File:${city}.jpg`,
          ns: 6,
          imageinfo: [
            {
              url: `https://images.test/${city}.jpg`,
              thumburl: `https://images.test/${city}.jpg`,
              width: 800,
              height: 600,
              mime: 'image/jpeg',
              size: 100000,
            },
          ],
          categories: [],
        },
      ];
    else if (url.searchParams.get('prop') === 'imageinfo')
      pages = [
        {
          title,
          imageinfo: [
            {
              timestamp: '2025-01-01T00:00:00Z',
              extmetadata: {
                Artist: { value: title },
                LicenseShortName: { value: 'CC BY-SA 4.0' },
              },
            },
          ],
        },
      ];
    else
      pages = city
        ? [
            {
              title,
              extract: `这是${city}市的地铁车站。`,
              fullurl: `https://city-cache.test/${city}`,
            },
          ]
        : [{ title, missing: true }];
    return { ok: true, json: async () => ({ query: { pages } }) };
  };
  const values = {};
  for (const city of ['长春', '大连', '上海', '大连', '长春']) {
    const media = await loadQiuwenSubjectMedia({
      kind: 'station',
      name: '人民广场',
      city,
      config: {
        railway: { stationMedia: true, qiuwenBase: 'https://city-cache.test', timeoutMs: 1000 },
      },
      fetchImpl,
    });
    assert.ok(media?.imageDataUri, city);
    if (values[city]) assert.equal(media.imageDataUri, values[city]);
    values[city] = media.imageDataUri;
  }
  assert.equal(new Set(Object.values(values)).size, 3);
  assert.equal(seen.length, 3, '每城独立照片，重复查询仍可缓存');
});

test('不因搜索参数带正确城市而接受错误百科页照片', async () => {
  clearRailwayCache();
  const requested = [];
  const result = await loadQiuwenSubjectMedia({
    kind: 'station',
    name: '人民广场',
    city: '长春',
    config: {
      railway: { stationMedia: true, qiuwenBase: 'https://city-test.invalid', timeoutMs: 1000 },
    },
    fetchImpl: async (raw) => {
      const url = new URL(raw);
      requested.push(url);
      if (url.searchParams.get('list') === 'search')
        return { ok: true, json: async () => ({ query: { search: [{ title: '人民广场站' }] } }) };
      return {
        ok: true,
        json: async () => ({
          query: {
            pages: [
              {
                title: '人民广场站',
                extract: '人民广场站是大连地铁2号线的车站。',
                pageimage: 'wrong-city.jpg',
              },
            ],
          },
        }),
      };
    },
  });
  assert.equal(result, null);
  assert.ok(requested.length > 0);
  assert.ok(
    !requested.some((url) => url.searchParams.get('prop') === 'imageinfo'),
    '拒绝错城页后不得下载照片',
  );
});
