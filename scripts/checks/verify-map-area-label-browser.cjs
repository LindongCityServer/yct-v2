// Local browser regression for #58. Set PLAYWRIGHT_MODULE_PATH and
// YCT_TEST_MARKER_SNAPSHOT to a saved public /api/map/markers response.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');
const base = process.env.YCT_TEST_BASE_URL || 'http://127.0.0.1:3333';
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(base).hostname));
const snapshot = JSON.parse(fs.readFileSync(process.env.YCT_TEST_MARKER_SNAPSHOT, 'utf8'));
const markers = snapshot.snapshot.markers;
const park = markers.find((m) => m.label === '怒江公园' && m.geometry.type === 'Polygon');
const other = markers.find((m) => m.label === '兴工公园' && m.geometry.type === 'Polygon');
const point = markers.find((m) => m.label === '怒江公园东' && m.geometry.type === 'Point');
assert.ok(park && other && point, 'Public snapshot must contain the three regression POIs');

(async () => {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  try {
    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: 'zh-CN',
    });
    await context.route('**/api/**', async (route) => {
      const path = new URL(route.request().url()).pathname;
      let data = {
        items: [],
        meta: { sourceStatus: 'ready' },
        snapshot: { markers: [] },
        lines: [],
        results: [],
      };
      if (path === '/api/map/markers')
        data = { ...snapshot, snapshot: { ...snapshot.snapshot, markers: [park, other, point] } };
      if (path === '/api/account/status')
        data = { accountStatus: 'anonymous', badge: { kind: 'none', count: 0, label: '' } };
      if (path === '/api/map/poi-categories')
        data.items = [{ id: 'park', name: '公园绿地', acceptsPublicSubmissions: true }];
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) });
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const panel = page.locator('.map-poi-detail-panel');
    const label = (m) => page.locator('button.map-shape-poi-center').filter({ hasText: m.label });
    const close = async () => {
      await panel.getByRole('button', { name: '关闭地点信息', exact: true }).click();
      await panel.waitFor({ state: 'detached' });
    };
    const expectPanel = async (m) => {
      await panel.waitFor();
      assert.ok((await panel.innerText()).includes(m.label), `Expected ${m.label}`);
      assert.ok(!(await panel.getAttribute('class')).includes('is-collapsed'));
    };
    for (const mode of ['satellite', 'road-network', 'traffic']) {
      await page.goto(`${base}/map?marker=${encodeURIComponent(park.id)}`);
      await panel.waitFor({ timeout: 120000 });
      await page.locator('button[aria-controls="map-layer-panel"]').click();
      await page
        .locator('.map-browse-mode-control')
        .getByRole('tab')
        .nth(['satellite', 'road-network', 'traffic'].indexOf(mode))
        .click();
      await page.locator('button[aria-controls="map-layer-panel"]').click();
      await close();
      await label(park).click();
      if (process.env.YCT_EXPECT_BUG === '1') {
        await page.waitForTimeout(400);
        assert.equal(await panel.count(), 0);
        await page.screenshot({ path: 'tmp/issue58/before.png' });
        console.log('REPRODUCED satellite: clicking 怒江公园 label does not open details');
        return;
      }
      await expectPanel(park);
      await page.screenshot({ path: `tmp/issue58/after-${mode}.png` });
      await close();
      await label(park).click();
      await expectPanel(park);
      // Flat modes show only the selected area until its panel closes.
      await close();
      for (let i = 0; i < 3; i++) {
        await page.mouse.move(700, 700);
        await page.mouse.down();
        await page.mouse.move(1350, 900, { steps: 10 });
        await page.mouse.up();
      }
      await label(other).click();
      await expectPanel(other);
      await close();
      await label(other).click();
      await expectPanel(other);
      await close();
      const box = await label(other).boundingBox();
      assert.ok(box);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width / 2 + 90, box.y + box.height / 2 + 30, { steps: 10 });
      await page.mouse.up();
      await page.waitForTimeout(400);
      assert.equal(await panel.count(), 0, 'Dragging a label must not open details');
      console.log(`PASS ${mode}: open, close/reopen, second area, drag suppression`);
    }
    await page.goto(`${base}/map?marker=${encodeURIComponent(park.id)}`);
    await expectPanel(park);
    await close();
    await page.getByRole('button', { name: '测量距离与面积', exact: true }).click();
    const measureBox = await label(park).boundingBox();
    assert.ok(measureBox);
    await page.mouse.click(
      measureBox.x + measureBox.width / 2,
      measureBox.y + measureBox.height / 2,
    );
    assert.equal(await panel.count(), 0, 'Measurement takes precedence over POI selection');
    await page.getByRole('button', { name: '测量距离与面积', exact: true }).click();
    await label(park).click();
    await expectPanel(park);
    console.log('PASS measurement precedence and selection restored after exit');
    await panel.getByRole('button', { name: '查看路线', exact: true }).click();
    await page
      .locator('.map-route-endpoint-row')
      .first()
      .getByRole('button', { name: '修改', exact: true })
      .click();
    await page.getByRole('textbox', { name: '输入路线起点', exact: true }).waitFor();
    await label(park).click();
    assert.equal(await panel.count(), 0, 'Route editing must not open POI details');
    await page
      .getByRole('textbox', { name: '输入路线起点', exact: true })
      .waitFor({ state: 'detached' });
    console.log(
      'PASS route endpoint selection takes precedence:',
      await page.locator('.map-route-endpoint-row').first().innerText(),
    );
    await page.goto(`${base}/map?marker=${encodeURIComponent(park.id)}`);
    await expectPanel(park);
    await close();
    await page.locator('button[aria-controls="map-layer-panel"]').click();
    await page.getByRole('button', { name: '投稿 POI', exact: true }).click();
    await page.getByRole('button', { name: '在地图上选点', exact: true }).click();
    await page.locator('.map-coordinate-pick-hint').waitFor();
    const pickBox = await label(park).boundingBox();
    assert.ok(pickBox);
    await page.mouse.click(pickBox.x + pickBox.width / 2, pickBox.y + pickBox.height / 2);
    await page.locator('.map-coordinate-pick-hint').waitFor({ state: 'detached' });
    await page.getByRole('dialog').waitFor();
    assert.equal(await panel.count(), 0, 'Coordinate picking must not open POI details');
    console.log('PASS coordinate picking takes precedence (no submission sent)');
    await page.goto(`${base}/map?marker=${encodeURIComponent(point.id)}`);
    await expectPanel(point);
    await close();
    await page.locator(`button.map-marker-dot[data-map-marker-id="${point.id}"]`).click();
    await expectPanel(point);
    console.log('PASS ordinary point POI');
    await page.screenshot({ path: 'tmp/issue58/after.png' });
    assert.deepEqual(errors, []);
    console.log(
      `Browser: ${browser.version()}; public POI snapshot; desktop 1440x1000; no page errors`,
    );
  } finally {
    await browser.close();
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
