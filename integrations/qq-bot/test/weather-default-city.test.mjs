import assert from 'node:assert/strict';
import test from 'node:test';
import { handleCommand, resolveDefaultWeatherCity } from '../src/commands.mjs';
import { MaterialSourceStore } from '../src/material-sources.mjs';
import { fetchOpenMapCityDirectory } from '../src/signage.mjs';

/**
 * 需求：`/天气` 不写城市时，默认地点先按本群随机物料的数据源推断，取不到再回退
 * `QQ_BOT_WEATHER_CITY`（下面用「上海」模拟配置的默认城市）。
 *
 * 数据源口径：
 * - `openmap`：群配置城市 id → CGo OpenMap 官方城市目录中文名，多城市固定取第一个；
 * - `sample`：示例线网城市沈阳（常量，不联网）；
 * - `server`：服务器线网是虚构的「临东」，直接回退默认城市。
 * 显式地点（`/天气 上海`、「上海天气」）始终覆盖默认地点。
 */

const fallbackCity = '上海';

function createConfig() {
  return {
    weather: { city: fallbackCity },
    yct: { baseUrl: 'http://yct.test' },
  };
}

function groupContext(groupId = 'group-1') {
  return { kind: 'group', groupId, userId: 'user-1', userName: '测试', role: 'owner' };
}

function createStore(source = 'server', cities = []) {
  const store = new MaterialSourceStore({});
  if (source !== 'server') {
    store.setSource('group-1', source, { role: 'owner', name: '群主' }, cities);
  }
  return store;
}

/** 城市目录 mock：记录请求；只回 `items`，天气查询由注入的 weatherReport 处理。 */
function createDirectoryFetch(cities, { failTimes = 0 } = {}) {
  const calls = [];
  let remainingFailures = failTimes;
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (remainingFailures > 0) {
      remainingFailures -= 1;
      throw new Error('ECONNREFUSED');
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return { items: cities };
      },
    };
  };
  return { fetchImpl, calls };
}

/** 记录实际查询的地点；`throwFor` 里的城市模拟天气接口查不到（用于验证查询失败回退）。 */
function createWeatherRecorder({ throwFor = [] } = {}) {
  const asked = [];
  const weatherReport = async ({ city }) => {
    asked.push(city);
    if (throwFor.includes(city)) {
      throw new Error(`没查到“${city}”的天气，请把 QQ_BOT_WEATHER_CITY 改成真实城市名。`);
    }
    return {
      text: `${city}天气：\n现在 15℃、晴。`,
      place: city,
      cardPlace: city,
      regionLabel: '',
      updated: '',
      current: { temp: '15', condition: '晴' },
      days: [{ label: '今天', low: '10', high: '18', condition: '晴' }],
    };
  };
  return { asked, weatherReport };
}

async function runWeather({
  text,
  store,
  config = createConfig(),
  fetchImpl,
  weatherReport,
  context = groupContext(),
}) {
  return handleCommand({
    text,
    config,
    context,
    logger: { warn() {}, debug() {} },
    materialSourceStore: store,
    fetchImpl:
      fetchImpl ??
      (async (url) => {
        throw new Error(`不应发起网络请求：${url}`);
      }),
    weatherReport,
  });
}

test('群数据源是 sample：默认地点用示例线网城市沈阳，且不请求城市目录', async () => {
  const { asked, weatherReport } = createWeatherRecorder();
  const { fetchImpl, calls } = createDirectoryFetch([]);
  const store = createStore('sample');

  const result = await runWeather({ text: '天气', store, fetchImpl, weatherReport });
  assert.deepEqual(asked, ['沈阳']);
  assert.match(result.reply, /沈阳天气/);
  assert.equal(result.card?.place, '沈阳');

  // 自然触发词「天气怎么样」同样走默认地点。
  await runWeather({ text: '天气怎么样', store, fetchImpl, weatherReport });
  assert.deepEqual(asked, ['沈阳', '沈阳']);
  assert.deepEqual(calls, [], '示例线网城市是常量，不应请求城市目录');
});

test('群数据源是 server：虚构临东无法查天气，直接回退 QQ_BOT_WEATHER_CITY', async () => {
  const { asked, weatherReport } = createWeatherRecorder();
  const { fetchImpl, calls } = createDirectoryFetch([]);
  const result = await runWeather({
    text: '/天气',
    store: createStore('server'),
    fetchImpl,
    weatherReport,
  });
  assert.deepEqual(asked, [fallbackCity]);
  assert.match(result.reply, /上海天气/);
  assert.deepEqual(calls, [], '服务器线网不需要查城市目录');
});

test('单聊 / 没有群数据源配置：回退 QQ_BOT_WEATHER_CITY，不读群配置', async () => {
  const { asked, weatherReport } = createWeatherRecorder();
  const { fetchImpl, calls } = createDirectoryFetch([{ id: 'suzhou', name: '苏州' }]);
  const store = createStore('openmap', ['suzhou']);

  const result = await runWeather({
    text: '天气',
    store,
    fetchImpl,
    weatherReport,
    context: { kind: 'c2c', userId: 'user-1' },
  });
  assert.deepEqual(asked, [fallbackCity]);
  assert.match(result.reply, /上海天气/);
  assert.deepEqual(calls, [], '单聊不读群数据源');
});

test('群数据源是 openmap 单城市：默认地点用城市目录里的中文名', async () => {
  const { asked, weatherReport } = createWeatherRecorder();
  const { fetchImpl, calls } = createDirectoryFetch([
    { id: 'suzhou', name: '苏州', status: 'active' },
  ]);
  const result = await runWeather({
    text: '/天气',
    store: createStore('openmap', ['suzhou']),
    fetchImpl,
    weatherReport,
  });
  assert.deepEqual(asked, ['苏州']);
  assert.match(result.reply, /苏州天气/);
  assert.equal(result.card?.place, '苏州');
  assert.equal(calls.length, 1);
  assert.ok(calls[0].endsWith('/api/materials/openmap-cities'), calls[0]);
});

test('群数据源是 openmap 多城市：固定取第一个启用城市（/数据源 保存顺序）', async () => {
  const directory = [
    { id: 'suzhou', name: '苏州', status: 'active' },
    { id: 'nanjing', name: '南京', status: 'active' },
  ];
  const { fetchImpl } = createDirectoryFetch(directory);
  const store = createStore('openmap', ['nanjing', 'suzhou']);
  const config = createConfig();

  // 目录顺序是苏州在前，但群配置第一个城市是南京 → 取南京（不跟目录顺序、也不随机）。
  const resolved = await resolveDefaultWeatherCity({
    context: groupContext(),
    config,
    fetchImpl,
    materialSourceStore: store,
    logger: { warn() {} },
  });
  assert.deepEqual(resolved, { city: '南京', source: 'openmap', cityId: 'nanjing' });

  const { asked, weatherReport } = createWeatherRecorder();
  await runWeather({ text: '天气', store, config, fetchImpl, weatherReport });
  assert.deepEqual(asked, ['南京']);
});

test('openmap 城市目录不可用：回退 QQ_BOT_WEATHER_CITY', async () => {
  const { asked, weatherReport } = createWeatherRecorder();
  const { fetchImpl } = createDirectoryFetch([], { failTimes: 1 });
  const result = await runWeather({
    text: '天气',
    store: createStore('openmap', ['suzhou']),
    fetchImpl,
    weatherReport,
  });
  assert.deepEqual(asked, [fallbackCity]);
  assert.match(result.reply, /上海天气/);
});

test('openmap 城市 id 不在城市目录里：回退 QQ_BOT_WEATHER_CITY', async () => {
  const { asked, weatherReport } = createWeatherRecorder();
  const { fetchImpl } = createDirectoryFetch([{ id: 'nanjing', name: '南京' }]);
  const result = await runWeather({
    text: '天气',
    store: createStore('openmap', ['suzhou']),
    fetchImpl,
    weatherReport,
  });
  assert.deepEqual(asked, [fallbackCity]);
});

test('城市目录失败不写缓存：下一次查询会重试并恢复用城市名', async () => {
  const { asked, weatherReport } = createWeatherRecorder();
  const { fetchImpl, calls } = createDirectoryFetch([{ id: 'suzhou', name: '苏州' }], {
    failTimes: 1,
  });
  const store = createStore('openmap', ['suzhou']);
  const config = createConfig();
  await runWeather({ text: '天气', store, config, fetchImpl, weatherReport });
  await runWeather({ text: '天气', store, config, fetchImpl, weatherReport });
  assert.deepEqual(asked, [fallbackCity, '苏州']);
  assert.equal(calls.length, 2, '失败不缓存、成功后缓存');
});

test('城市目录缓存：同一群连续查天气只请求一次目录', async () => {
  const { asked, weatherReport } = createWeatherRecorder();
  const { fetchImpl, calls } = createDirectoryFetch([{ id: 'suzhou', name: '苏州' }]);
  const store = createStore('openmap', ['suzhou']);
  const config = createConfig();
  await runWeather({ text: '天气', store, config, fetchImpl, weatherReport });
  await runWeather({ text: '天气', store, config, fetchImpl, weatherReport });
  assert.deepEqual(asked, ['苏州', '苏州']);
  assert.equal(calls.length, 1);
});

test('群数据源推出的地点查询失败：回退 QQ_BOT_WEATHER_CITY 再试一次', async () => {
  const { asked, weatherReport } = createWeatherRecorder({ throwFor: ['太原'] });
  const { fetchImpl } = createDirectoryFetch([{ id: 'taiyuan', name: '太原' }]);
  const result = await runWeather({
    text: '天气',
    store: createStore('openmap', ['taiyuan']),
    fetchImpl,
    weatherReport,
  });
  assert.deepEqual(asked, ['太原', fallbackCity]);
  assert.match(result.reply, /上海天气/);
  assert.equal(result.card?.place, '上海');
});

test('显式城市始终覆盖群数据源默认地点，且不查城市目录', async () => {
  const { asked, weatherReport } = createWeatherRecorder();
  const { fetchImpl, calls } = createDirectoryFetch([{ id: 'suzhou', name: '苏州' }]);
  const store = createStore('openmap', ['suzhou']);

  await runWeather({ text: '天气 北京', store, fetchImpl, weatherReport });
  await runWeather({ text: '广州天气', store, fetchImpl, weatherReport });
  await runWeather({ text: '/天气 深圳', store, fetchImpl, weatherReport });
  assert.deepEqual(asked, ['北京', '广州', '深圳']);
  assert.deepEqual(calls, [], '显式地点不读群数据源、不请求城市目录');

  // 示例线网同理：显式地点不能用沈阳覆盖。
  const sampleRun = createWeatherRecorder();
  await runWeather({
    text: '北京天气',
    store: createStore('sample'),
    fetchImpl,
    weatherReport: sampleRun.weatherReport,
  });
  assert.deepEqual(sampleRun.asked, ['北京']);
});

test('显式城市查询失败保持原报错，不静默换成默认城市', async () => {
  const { asked, weatherReport } = createWeatherRecorder({ throwFor: ['北京'] });
  const result = await runWeather({
    text: '天气 北京',
    store: createStore('sample'),
    fetchImpl: async () => {
      throw new Error('不应联网');
    },
    weatherReport,
  });
  assert.deepEqual(asked, ['北京']);
  assert.match(result.reply, /北京天气 执行失败/);
  assert.doesNotMatch(result.reply, /上海/);
});

test('resolveDefaultWeatherCity：无群配置 / server 返回空，sample 返回沈阳，openmap 缺城市返回空', async () => {
  const config = createConfig();
  const context = groupContext();
  assert.deepEqual(
    await resolveDefaultWeatherCity({
      context: { kind: 'c2c', userId: 'user-1' },
      config,
      logger: { warn() {} },
    }),
    { city: '', source: '', cityId: '' },
  );
  assert.deepEqual(
    await resolveDefaultWeatherCity({
      context,
      config,
      materialSourceStore: createStore('server'),
      logger: { warn() {} },
    }),
    { city: '', source: 'server', cityId: '' },
  );
  assert.deepEqual(
    await resolveDefaultWeatherCity({
      context,
      config,
      materialSourceStore: createStore('sample'),
      logger: { warn() {} },
    }),
    { city: '沈阳', source: 'sample', cityId: '' },
  );

  // 旧配置：openmap 但城市列表缺失（正常加载时会被归一成 server；这里直接注入内部数据）
  // 同样按“取不到城市”处理，不联网、回退默认城市。
  const store = new MaterialSourceStore({});
  store.data.groups['group-1'] = { source: 'openmap', updatedAt: '', updatedByRole: 'owner' };
  assert.deepEqual(
    await resolveDefaultWeatherCity({
      context,
      config,
      materialSourceStore: store,
      logger: { warn() {} },
    }),
    { city: '', source: 'openmap', cityId: '' },
  );
});

test('城市目录缓存 10 分钟：TTL 内命中缓存，过期后重新请求', async () => {
  const { fetchImpl, calls } = createDirectoryFetch([{ id: 'suzhou', name: '苏州' }]);
  const config = createConfig();
  const start = 1_000_000;
  const first = await fetchOpenMapCityDirectory({ config, fetchImpl, now: () => start });
  assert.deepEqual(
    first.cities.map((city) => city.name),
    ['苏州'],
  );
  await fetchOpenMapCityDirectory({ config, fetchImpl, now: () => start + 9 * 60 * 1000 });
  assert.equal(calls.length, 1, 'TTL 内命中缓存，不重复请求');
  await fetchOpenMapCityDirectory({ config, fetchImpl, now: () => start + 11 * 60 * 1000 });
  assert.equal(calls.length, 2, 'TTL 过期后重新请求');
});
