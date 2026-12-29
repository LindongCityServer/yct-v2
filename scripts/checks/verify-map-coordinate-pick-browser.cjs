// 已启动本地 Web 开发服务后：node scripts/checks/verify-map-coordinate-pick-browser.cjs
// 可用 YCT_TEST_BASE_URL 覆盖回环地址，PLAYWRIGHT_MODULE_PATH 指定 Playwright 模块。
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');

const base = process.env.YCT_TEST_BASE_URL || 'http://127.0.0.1:3300';
if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname))
  throw new Error('Use a loopback test server');

const marker = {
  id: 'test',
  categoryId: 'commerce',
  label: 'MapPoint',
  geometry: { type: 'Point', coordinates: [-1050, -815] },
  spatial: { hideMarkerIcon: true },
};

async function mockApi(context) {
  await context.route('**/api/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data = {
      items: [],
      meta: { sourceStatus: 'ready' },
      snapshot: { markers: [] },
      lines: [],
      results: [],
    };
    if (path === '/api/map/markers') data.snapshot.markers = [marker];
    if (path === '/api/map/poi-categories')
      data.items = [{ id: 'commerce', name: 'Commerce', acceptsPublicSubmissions: true }];
    if (path === '/api/account/status')
      data = { accountStatus: 'anonymous', badge: { kind: 'none', count: 0, label: '' } };
    await route.fulfill({ json: data });
  });
}

(async () => {
  const browser = await chromium.launch({
    channel: 'msedge',
    headless: true,
    args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  });
  try {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 844 },
      hasTouch: true,
      reducedMotion: 'reduce',
      locale: 'zh-CN',
      serviceWorkers: 'block',
    });
    await mockApi(context);
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const button = (name) => page.getByRole('button', { name, exact: true });
    const details = page.locator('.map-poi-detail-panel');
    const endpoint = (i) => page.locator('.map-route-endpoint-row').nth(i);
    const value = (i) => endpoint(i).locator('.map-route-endpoint-value').innerText();
    const open = async () => {
      await page.goto(`${base}/map?map3d=1&map3dheading=35&map3dpitch=51`, { timeout: 120000 });
      await page.waitForFunction(() => window.__yctMap3d?.getLabelScreenPositions()[0]);
    };
    const labelPoint = () =>
      page.evaluate(() => {
        const { x, y } = window.__yctMap3d.getLabelScreenPositions()[0];
        return [Math.round(x), Math.round(y - 5)];
      });
    const expectNoPick = async (count) => {
      const stats = await page.evaluate(() => window.__yctMap3d.getDebugStats());
      assert.equal(stats.pointerUps, count, '手势必须实际到达画布');
      assert.equal(stats.picks, 0, '不应触发拾取');
      assert.equal(await details.count(), 0);
    };
    const hudAt = async (x, y) => {
      const hud = page.locator('.map-coordinate-chip');
      await page.waitForTimeout(70); // HUD 每 60ms 最多上报一次。
      const previous = await hud.textContent();
      await page.mouse.move(x, y);
      const next = hud.filter({ hasText: /X .* \/ Z /, hasNotText: previous });
      return (await next.textContent()).replaceAll(',', '').match(/-?\d+/g).map(Number);
    };

    await open();
    await button('路线规划').click();
    await button('输入路线起点').click();
    const origin = await hudAt(848, 395);
    await page.mouse.click(848, 395);
    assert.equal(await value(0), origin.join(', '));
    const destination = await hudAt(604, 495);
    await button('输入路线终点').click(); // 先移开鼠标，触屏不能复用上次光标位置。
    await page.touchscreen.tap(604, 495);
    assert.equal(await value(1), destination.join(', '));
    console.log('PASS perspective: mouse origin', origin, 'touch destination', destination);

    // 两端填完会自动调整相机；重新打开，确保以下两组测试命中同一标记。
    await open();
    const point = await labelPoint();
    await page.touchscreen.tap(...point);
    await expectNoPick(1);
    await button('路线规划').click();
    await button('输入路线起点').click();
    await page.mouse.click(...point);
    assert.equal(await value(0), marker.label);
    assert.equal(await details.count(), 0);
    console.log('PASS normal tap ignored, route keeps marker name');

    await open();
    await page.locator('button[aria-controls="map-layer-panel"]').click();
    await button('投稿 POI').click();
    await button('在地图上选点').click();
    await page.locator('.map-coordinate-pick-hint').waitFor();
    const target = await labelPoint();
    const ground = await hudAt(...target);
    assert.notDeepEqual(ground, marker.geometry.coordinates);
    await page.mouse.click(...target);
    const inputs = page.getByRole('dialog').locator('.map-poi-coordinate-row input');
    await inputs.first().waitFor();
    assert.deepEqual(await inputs.evaluateAll((els) => els.map((el) => el.valueAsNumber)), ground);
    assert.equal(await details.count(), 0);
    console.log('PASS POI picks ground through marker', ground);

    await open();
    await button('3D 视图').click();
    await page.waitForFunction(() => window.__yctMap3d.getCamera().pitch > 89.49);
    await button('路线规划').click();
    await button('输入路线起点').click();
    const cdp = await context.newCDPSession(page);
    const touch = (type, ...touchPoints) =>
      cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
    const finger = { x: 848, y: 395, id: 1 };
    await touch('touchStart', finger);
    await touch('touchCancel');
    await touch('touchStart', finger, { x: 604, y: 495, id: 2 });
    await touch('touchEnd');
    await page.mouse.move(848, 395);
    await page.mouse.down();
    await page.mouse.move(908, 395, { steps: 4 });
    await page.mouse.up();
    await expectNoPick(4); // 取消一次、双指松开两次、拖动松开一次。
    assert.ok(await endpoint(0).locator('input').isVisible(), '取消、双指和拖动不能结束编辑');
    const flat = await hudAt(604, 495);
    await page.touchscreen.tap(604, 495);
    assert.equal(await value(0), flat.join(', '));
    console.log('PASS cancel, two fingers, drag ignored; flat tap', flat);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
