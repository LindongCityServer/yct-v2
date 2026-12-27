// 复用本地 Web 服务和 Edge。只读取公开线路/标记；所有后台请求都在浏览器内拦截。
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');

const base = process.env.YCT_TEST_BASE_URL || 'http://127.0.0.1:3300';
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname)) {
  throw new Error('Use a loopback test server');
}
const timeout = 120000;
const cases = [
  [
    'bus:35:902路',
    [
      ['down', '外环', 11],
      ['up', '内环', 15],
    ],
  ],
  [
    'bus:36:903路',
    [
      ['down', '外环', 21],
      ['up', '内环', 20],
    ],
  ],
  ['bus:52:V108路', [['down', '内环', 11]]],
  ['bus:51:V105路', [['up', '环行（反向）', 20]]],
];
const longLabel = 'W'.repeat(40);
const mobile = { width: 375, height: 812 };

async function readPublic(path) {
  const response = await fetch(base + path, {
    redirect: 'error',
    signal: AbortSignal.timeout(timeout),
  });
  assert.equal(response.status, 200, path);
  return response.json();
}

async function checkWidth(locator) {
  const dimensions = await locator.evaluate((element) => {
    const { left, right } = element.getBoundingClientRect();
    return {
      left,
      right,
      viewport: innerWidth,
      client: element.clientWidth,
      scroll: element.scrollWidth,
    };
  });
  const { left, right, viewport, client, scroll } = dimensions;
  assert.ok(
    client > 0 && left >= -1 && right <= viewport + 1 && scroll <= client + 1,
    JSON.stringify(dimensions),
  );
}

async function checkEditor(page, source) {
  // 模拟仍没有环向字段的已导入草稿。重复站的两次停靠不能相互覆盖。
  const stops = source.stationStops.map(({ stationSourceId, sequence, oneWay }) => ({
    stationSourceId,
    sequence,
    oneWay,
    stopDirections: { down: sequence !== 7, up: sequence !== 14 },
    stopLocationRefs:
      sequence === 14 ? [{ scope: 'down', markerId: 'test-platform', label: '二号站台' }] : [],
  }));
  const line = {
    sourceId: source.id,
    mode: 'bus',
    name: source.name,
    operationStatus: 'operating',
    stationSourceIds: stops.map((stop) => stop.stationSourceId),
    stops,
    directionLabels: { down: '旧下行', up: '旧上行' },
  };
  const revision = {
    revisionId: 'direction-fixture',
    importedAt: '2026-01-01T00:00:00Z',
    status: 'imported',
    sourceProviderId: 'fixture',
    sourcePath: 'fixture',
    sourceFiles: [],
    validation: { errors: [], warnings: [], issues: [] },
    lines: [line],
    stations: [
      ...new Map(
        source.stationStops.map(({ stationSourceId, stationName }) => [
          stationSourceId,
          { sourceId: stationSourceId, name: stationName, aliases: [] },
        ]),
      ).values(),
    ],
  };
  const saves = [];
  const datasets = '/api/admin/transit/datasets';
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const path = decodeURIComponent(new URL(request.url()).pathname);
    if (
      request.method() === 'PATCH' &&
      path === `${datasets}/${revision.revisionId}/lines/${line.sourceId}`
    ) {
      saves.push(request.postDataJSON());
      return route.fulfill({ json: revision });
    }
    if (path === datasets) return route.fulfill({ json: { items: [revision] } });
    return mockEmpty(route);
  });
  await page.setViewportSize(mobile);
  const editorUrl = `${base}/admin/transit?openLineId=${encodeURIComponent(line.sourceId)}`;
  await page.goto(editorUrl, { waitUntil: 'domcontentloaded', timeout });
  const dialog = page.locator('.admin-transit-dialog');
  await dialog.waitFor({ timeout });
  const down = dialog.getByLabel('正向方向标签（下行）');
  const up = dialog.getByLabel('反向方向标签（上行）');
  for (const [field, value, placeholder] of [
    [down, '旧下行', '外环'],
    [up, '旧上行', '内环'],
  ]) {
    assert.equal(await field.inputValue(), value);
    assert.equal(await field.getAttribute('placeholder'), placeholder);
    assert.equal(await field.getAttribute('maxlength'), '40');
    await field.fill(longLabel + '超限');
    assert.equal(await field.inputValue(), longLabel);
  }
  await checkWidth(dialog);
  await checkWidth(down.locator('..'));
  await checkWidth(up.locator('..'));
  await down.fill('  经广场 · 快线方向  ');
  await up.fill('   ');
  await dialog.getByRole('button', { name: '保存线路', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(saves.length, 1);
  const [payload] = saves;
  assert.deepEqual(payload.directionLabels, { down: '经广场 · 快线方向', up: '' });
  assert.deepEqual(payload.stationSourceIds, line.stationSourceIds);
  assert.deepEqual(
    payload.routeNodes.map((node) => node.direction),
    stops.map((stop) => stop.oneWay ?? 'both'),
  );
  assert.deepEqual(
    payload.stopDirections,
    stops.map((stop) => ({ stationSourceId: stop.stationSourceId, ...stop.stopDirections })),
  );
  assert.deepEqual(
    payload.stopLocationRefs,
    stops.map((stop) => ({ stationSourceId: stop.stationSourceId, refs: stop.stopLocationRefs })),
  );
  console.log(
    'PASS mock editor: placeholders, values, length, mobile width, PATCH, repeated visits',
  );

  // 历史草稿可能有额外路径节点。只改文案时不能将它们写成新的停靠站。
  line.routeNodes = structuredClone(payload.routeNodes);
  line.routeNodes.splice(
    2,
    0,
    { kind: 'waypoint', x: 1, z: 2, direction: 'both' },
    line.routeNodes[1],
  );
  await page.goto(editorUrl, { waitUntil: 'domcontentloaded', timeout });
  await dialog.waitFor({ timeout });
  await down.fill('经路口');
  await dialog.getByRole('button', { name: '保存线路', exact: true }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(saves.length, 2);
  assert.equal(saves[1].directionLabels.down, '经路口');
  assert.deepEqual(saves[1].stationSourceIds, line.stationSourceIds);
  for (const field of [
    'routeNodes',
    'oneWayStops',
    'stopDirections',
    'stopLocationRefs',
    'segmentPaths',
  ]) {
    assert.equal(saves[1][field], undefined, field);
  }
  console.log('PASS mock editor: label-only edit preserves mismatched historical path');
}

function mockEmpty(route) {
  const path = new URL(route.request().url()).pathname;
  const json =
    path === '/api/account/status'
      ? { accountStatus: 'anonymous', badge: { kind: 'none', count: 0, label: '' } }
      : { items: [], meta: { sourceStatus: 'ready' }, snapshot: { markers: [] }, results: [] };
  return route.fulfill({ json });
}

async function checkMap(page, overview, markers) {
  let line;
  await page.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/transit/overview')
      return route.fulfill({ json: { ...overview, lines: [line] } });
    if (path === '/api/map/markers') return route.fulfill({ json: markers });
    return mockEmpty(route);
  });
  const tabs = page.locator('.map-line-direction-switch [role="tab"]');
  const stops = page.locator('.map-line-station-button');
  const openLine = async () => {
    await page.goto(`${base}/map?marker=${encodeURIComponent('transit-line-' + line.id)}`, {
      waitUntil: 'domcontentloaded',
      timeout,
    });
    await tabs.first().waitFor({ timeout });
    assert.equal(await tabs.first().getAttribute('aria-selected'), 'true');
  };
  for (const [id, directions] of cases) {
    line = overview.lines.find((item) => item.id === id);
    assert.ok(line, id);
    await openLine();
    assert.deepEqual(
      await tabs.allTextContents(),
      directions.map(([, label]) => label),
    );
    for (const [index, [side, label, count]] of directions.entries()) {
      if (index) await tabs.nth(index).click();
      assert.equal(await tabs.nth(index).getAttribute('aria-selected'), 'true');
      const expected = line.stationStops
        .filter((s) => (!s.oneWay || s.oneWay === side) && s.stopDirections?.[side] !== false)
        .map((s) => s.stationName.replace(/[|｜]+/g, ''));
      if (side === 'up') expected.reverse();
      assert.equal(expected.length, count);
      const names = await stops.evaluateAll((buttons) =>
        buttons.map((button) => button.firstChild.textContent.trim()),
      );
      assert.deepEqual(names, expected, `${id} ${label}`);
      console.log('PASS map', id, label, names.length);
    }
  }
  const labels = [longLabel, '环二路方向'.repeat(8)];
  line = {
    ...overview.lines.find((item) => item.id === cases[0][0]),
    directionLabels: { down: labels[0], up: labels[1] },
  };
  await page.setViewportSize(mobile);
  await openLine();
  assert.deepEqual(await tabs.allTextContents(), labels);
  await checkWidth(page.locator('.map-line-direction-switch'));
  for (const tab of await tabs.all()) await checkWidth(tab);
  console.log('PASS mobile map: 40-character custom labels');
}

(async () => {
  const overview = await readPublic('/api/transit/overview?includePlanned=1');
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const context = await browser.newContext({
      locale: 'zh-CN',
      reducedMotion: 'reduce',
      serviceWorkers: 'block',
    });
    // 即使页面拦截规则不再匹配，也不允许任何写请求或后台 API 请求到达服务端。
    await context.route('**/*', (route) => {
      const request = route.request();
      const url = new URL(request.url());
      return request.method() === 'GET' &&
        url.origin === new URL(base).origin &&
        !url.pathname.startsWith('/api/')
        ? route.continue()
        : route.abort();
    });
    const errors = [];
    const openPage = async () => {
      const page = await context.newPage();
      page.on('pageerror', (error) => {
        console.error(error.message);
        errors.push(error.message);
      });
      return page;
    };
    const editor = await openPage();
    await checkEditor(
      editor,
      overview.lines.find((line) => line.id === cases[0][0]),
    );
    await editor.close();
    await checkMap(await openPage(), overview, await readPublic('/api/map/markers'));
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
