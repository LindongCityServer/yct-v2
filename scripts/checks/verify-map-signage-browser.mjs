// Run with node --import tsx and PLAYWRIGHT_MODULE_PATH. Browser traffic never leaves the fixture.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { GET as adminGet, PUT } from '../../apps/web/app/api/admin/map/signage/route.ts';
import { GET as publicGet } from '../../apps/web/app/api/map/signage/route.ts';
import { POST } from '../../apps/web/app/api/admin/map/signage/upload/route.ts';
import { GET as imageGet } from '../../apps/web/app/api/map/signage-images/[imageId]/route.ts';
import { writePublicMapMarkerSnapshot } from '../../apps/web/lib/map-marker-public-snapshot-store.ts';

const require = createRequire(import.meta.url);
const web = createRequire(new URL('../../apps/web/package.json', import.meta.url));
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');
const esbuild = createRequire(require.resolve('tsx/package.json'))('esbuild');
const sharp = web('sharp');
const bundle = await esbuild.build({
  nodePaths: [path.resolve('apps/web/node_modules')],
  stdin: {
    resolveDir: process.cwd(),
    loader: 'tsx',
    contents: `
import {createRoot} from 'react-dom/client';
import {AdminMapSignagePanel} from './apps/web/components/admin-map-signage-panel';
createRoot(document.querySelector('#root')).render(<AdminMapSignagePanel/>);`,
  },
  bundle: true,
  write: false,
  platform: 'browser',
  format: 'iife',
  jsx: 'automatic',
  define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
});
const fixture = await mkdtemp(path.join(tmpdir(), 'yct-signage-browser-'));
const token = randomUUID();
const before = process.env;
process.env = {
  ...before,
  YCT_RUNTIME_ROOT: fixture,
  YCT_ADMIN_API_TOKEN: token,
  YCT_MAP_SIGNAGE_STORE_PATH: path.join(fixture, 'data.json'),
  YCT_MAP_MARKER_PUBLIC_SNAPSHOT_STORE_PATH: path.join(fixture, 'map.json'),
  YCT_MAP_SPATIAL_PROFILE_STORE_PATH: path.join(fixture, 'profile.json'),
  YCT_MAP_SIGNAGE_IMAGE_DIR: path.join(fixture, 'assets'),
  YCT_SESSION_STORE_PATH: path.join(fixture, 'sessions.json'),
  YCT_EVENT_OUTBOX_STORE_PATH: path.join(fixture, 'events.json'),
  YCT_POI_SUBMISSION_IMAGE_UPLOAD_DIR: path.join(fixture, 'poi'),
};
const origin = 'http://127.0.0.1:32123';
const worldId = 'lindong-overworld';
const errors = [];
const saves = [];
const single = {
  id: 'single',
  label: '同名路',
  categoryId: 'road',
  spatial: { worldId },
  geometry: {
    type: 'LineString',
    coordinates: [
      [10, -100],
      [10, 0],
    ],
    shapeMeta: { id: 'single-shape' },
  },
};
const markers = [
  single,
  { ...single, id: 'other-world', spatial: { worldId: 'example:nether' } },
  {
    ...single,
    id: 'multi',
    geometry: {
      type: 'MultiLineString',
      coordinates: [
        single.geometry.coordinates,
        [
          [12, -100],
          [12, 0],
        ],
      ],
      shapeMeta: [{ id: 'main' }, { id: 'ramp', roadRole: 'ramp' }],
    },
  },
  {
    ...single,
    id: 'legacy',
    geometry: { type: 'MultiPoint', coordinates: single.geometry.coordinates },
  },
  {
    ...single,
    id: 'no-id',
    geometry: {
      type: 'MultiLineString',
      coordinates: [
        single.geometry.coordinates,
        [
          [13, -100],
          [13, 0],
        ],
      ],
    },
  },
];
let markerFailure = false;
let browser;
try {
  const now = new Date().toISOString();
  await writePublicMapMarkerSnapshot({
    meta: { sourceStatus: 'ready', generatedAt: now },
    snapshot: { markers, fetchedAt: now },
    iconBaseUrl: origin,
  });
  browser = await chromium.launch({ channel: 'msedge', headless: true });
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route('**/*', async (route) => {
    const request = route.request(),
      url = new URL(request.url()),
      p = url.pathname;
    try {
      assert.equal(url.origin, origin);
      if (p === '/')
        return route.fulfill({
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><meta charset="utf-8"><div id="root"></div><script src="/bundle.js"></script>',
        });
      if (p === '/bundle.js')
        return route.fulfill({
          contentType: 'text/javascript; charset=utf-8',
          body: bundle.outputFiles[0].text,
        });
      if (p === '/api/map/markers')
        return markerFailure
          ? route.fulfill({ status: 502, json: { snapshot: { markers: [] } } })
          : route.fulfill({ json: { snapshot: { markers } } });
      if (p === '/api/map/spatial-profile')
        return route.fulfill({ json: { profile: { worldId, defaultY: 72 } } });
      if (p === '/favicon.ico') return route.fulfill({ status: 204 });
      const headers = new Headers({ 'x-yct-admin-api-token': token });
      const mime = request.headers()['content-type'];
      if (mime) headers.set('content-type', mime);
      const req = Object.assign(
        new Request(url, { headers, method: request.method(), body: request.postDataBuffer() }),
        { cookies: { get: () => undefined } },
      );
      let response;
      if (p === '/api/admin/map/signage/upload') response = await POST(req);
      else if (p === '/api/admin/map/signage' && request.method() === 'PUT') {
        saves.push(request.postDataJSON());
        response = await PUT(req);
      } else if (p === '/api/admin/map/signage') response = await adminGet(req);
      else if (p.startsWith('/api/map/signage-images/'))
        response = await imageGet(req, {
          params: Promise.resolve({ imageId: p.split('/').at(-1) }),
        });
      else throw Error(`unexpected path: ${p}`);
      assert.equal(response.ok, true, `${p}: ${response.status}`);
      await route.fulfill({
        status: response.status,
        contentType: response.headers.get('content-type'),
        body: Buffer.from(await response.arrayBuffer()),
      });
    } catch (error) {
      errors.push(String(error));
      await route.abort();
    }
  });
  await page.goto(origin);
  await page.getByText(/已读取修订 0/).waitFor();
  const png = await sharp({
    create: { width: 384, height: 192, channels: 3, background: '#166298' },
  })
    .png()
    .toBuffer();
  await page.getByLabel('标志名称').fill('测试路口');
  await page.getByLabel('标志类型').selectOption('road_guide');
  await page
    .getByLabel('选择图片')
    .setInputFiles({ name: 'fixture.png', mimeType: 'image/png', buffer: png });
  await page.getByRole('button', { name: '上传为草稿' }).click();
  await page.getByText(/图片已保存为草稿/).waitFor();
  const assetId = await page.locator('article code').first().textContent();
  const manifest = {
    format: 'yct.facilities.v1',
    worldId,
    dimension: 'minecraft:overworld',
    moduleId: 'LDSign',
    moduleVersion: '1.22.14',
    license: {
      licenseName: 'fixture',
      licenseUrl: 'https://example.org/rights',
      attribution: 'fixture',
      rightsConfirmed: true,
    },
    records: [
      {
        sourceRecordId: 'test',
        type: 'guide',
        title: '测试摆放',
        assetId,
        groundY: 64,
        anchor: [12, 70, -25],
        row: ['1', ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K'], 0, 0, 16],
      },
    ],
  };
  const importFile = async () => {
    await page.getByRole('button', { name: '模组离线导入' }).click();
    await page.getByLabel(/离线清单/).setInputFiles({
      name: 'fixture.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(manifest)),
    });
  };
  await importFile();
  await page.getByText(/1 个新摆放/).waitFor();
  const append = page.getByRole('button', { name: '追加到待保存草稿' });
  assert.ok(await append.isDisabled());
  await page.getByRole('checkbox').check();
  await append.click();
  const statuses = page.getByLabel('发布状态');
  assert.ok(await statuses.nth(1).isDisabled());
  assert.equal(saves.length, 0);
  await page.getByRole('button', { name: /保存修订 1/ }).click();
  await page.getByText(/已保存修订 2/).waitFor();
  assert.equal(saves[0].baseRevision, 1);
  assert.equal(saves[0].placements[0].status, 'draft');
  assert.equal('row' in saves[0].placements[0], false);
  assert.equal((await (await publicGet()).json()).snapshot.placements.length, 0);
  await statuses.first().selectOption('published');
  await statuses.nth(1).selectOption('published');
  await page.getByRole('button', { name: /保存修订 2/ }).click();
  await page.getByText(/已保存修订 3/).waitFor();
  const { snapshot } = await (await publicGet()).json();
  assert.equal(snapshot.placements.length, 1);
  assert.doesNotMatch(JSON.stringify(snapshot), /createdBy|updatedBy|\bls1:|\bpages\b/);
  assert.equal(snapshot.placements[0].source.templateId, '1');
  assert.equal(snapshot.placements[0].x, 10);
  await importFile();
  await page.getByText(/来源重复/).waitFor();
  assert.equal(saves.length, 2);
  assert.equal(snapshot.placements[0].source.semantics.left, 'B');

  const click = (name) => page.getByRole('button', { name, exact: true }).click();
  const save = async (revision) => {
    await page.getByRole('button', { name: new RegExp(`保存修订 ${revision}`) }).click();
    await page.getByText(`已保存修订 ${revision + 1}。`, { exact: true }).waitFor();
    return saves.at(-1);
  };
  const report = {
    errors: [],
    signs: [
      ['固化', 11, [0, 15, 72, -40], manifest.records[0].row],
      ['固化', 11, [0, 15, 72, -60], manifest.records[0].row],
    ],
  };
  await page.getByLabel(/离线清单/).setInputFiles({
    name: 'report.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(report)),
  });
  await page.getByLabel('来源版本').selectOption('1.22.17');
  await page.getByLabel('巡检记录').selectOption('gb:0:15:72:-40');
  await page.getByLabel('正面图片').selectOption(assetId);
  await page.getByLabel('实测地面 Y').fill('64');
  await page.getByLabel('许可名称').fill('fixture');
  await page.getByLabel('许可链接').fill('https://example.org/rights');
  await page.getByLabel('图片署名').fill('fixture');
  await page.getByLabel(/已核实所选正背面的展示授权/).check();
  await click('预览巡检记录');
  await page.getByLabel(/我已核对世界/).check();
  await append.click();
  const placementSection = page.getByRole('region', { name: '地图方向标志摆放' });
  await placementSection
    .getByText(/左转 B/)
    .first()
    .waitFor();
  await click('模组离线导入');
  await page.getByText(/可选 1 条主世界固化牌/).waitFor();
  assert.equal(await page.getByLabel('巡检记录').inputValue(), '');

  await click('路口进口车道');
  await click('添加路口');
  const road = page.getByLabel('进口道路').first();
  const shape = page.getByLabel('进口子线').first();
  const ground = page.getByLabel('路口地面 Y').first();
  assert.equal(await ground.inputValue(), '72');
  await ground.fill('');
  await page.getByText(/缺少路口地面 Y/).waitFor();
  await ground.fill('64');
  await page.getByLabel('路口 X').fill('10');
  await page.getByLabel('路口名称').fill('同名路口');
  assert.equal(await road.locator('option[value="other-world"]').count(), 0);
  await road.selectOption('single');
  assert.equal(await shape.inputValue(), 'single-shape');
  await road.selectOption('legacy');
  assert.equal(await shape.inputValue(), '');
  assert.ok(await shape.isDisabled());
  await road.selectOption('no-id');
  assert.ok(await shape.isDisabled());
  await page.getByText(/缺少可用的稳定子线 ID/).waitFor();
  await road.selectOption('multi');
  assert.equal(await shape.inputValue(), '');
  await page.getByLabel('发布状态').selectOption('published');
  await page.getByRole('button', { name: /保存修订 3/ }).click();
  await page.getByRole('status').filter({ hasText: '请明确选择进口子线' }).waitFor();
  assert.equal(saves.length, 2, 'invalid published binding never reached PUT');
  await shape.selectOption('ramp');
  await page.getByText(/车道待核实。可以先发布/).waitFor();
  await click('登记第一条车道');
  await click('删除车道');
  await click('登记第一条车道');
  await page.getByRole('listbox', { name: /去向/ }).selectOption(['left', 'straight']);
  await click('添加进口');
  await page.getByLabel('进口道路').nth(1).selectOption('single');
  await click('添加路口');
  await page.getByLabel('路口名称').nth(1).fill('同名路口');
  await page.getByLabel('路口地面 Y').nth(1).fill('');
  await page.getByLabel('进口道路').nth(2).selectOption('legacy');
  await click('方向标志');
  const junction = page.getByLabel('关联路口（同世界）');
  const approach = page.getByLabel('关联进口');
  const [first, second] = await junction
    .first()
    .locator('option')
    .evaluateAll((opts) => opts.slice(1).map((o) => o.value));
  assert.notEqual(first, second);
  for (const i of [0, 1]) {
    await junction.nth(i).selectOption(first);
    await approach.nth(i).selectOption({ index: 1 });
  }
  await junction.first().selectOption(second);
  assert.equal(await approach.first().inputValue(), '');
  await junction.first().selectOption(first);
  await approach.first().selectOption({ index: 1 });
  const bound = await save(3);
  assert.equal(bound.junctions[0].approaches[0].roadShapeId, 'ramp');
  assert.equal(bound.junctions[0].groundY, 64);
  assert.deepEqual(bound.junctions[0].approaches[0].lanes[0].movements, ['left', 'straight']);
  assert.ok(!bound.junctions[0].approaches[0].lanesPending);
  assert.ok(bound.junctions[0].approaches[1].lanesPending);
  assert.deepEqual(bound.junctions[0].approaches[1].lanes, []);
  assert.ok(!('groundY' in bound.junctions[1]));
  assert.ok(!('roadShapeId' in bound.junctions[1].approaches[0]));
  assert.equal(bound.placements[0].source.moduleVersion, '1.22.17');
  for (const p of bound.placements) {
    assert.equal(p.junctionId, first);
    assert.equal(p.approachId, bound.junctions[0].approaches[0].id);
  }
  const published = (await (await publicGet()).json()).snapshot;
  assert.equal(published.junctions[0].groundY, 64);
  assert.equal(published.placements[0].approachId, bound.placements[1].approachId);

  markerFailure = true;
  await click('刷新');
  await page.getByText(/道路与地点读取失败/).waitFor();
  await click('路口进口车道');
  assert.ok(await road.isDisabled());
  assert.equal(await road.inputValue(), 'multi');
  assert.equal(await shape.inputValue(), 'ramp');
  assert.equal(await page.getByLabel('路口地面 Y').nth(1).inputValue(), '');
  markerFailure = false;
  await click('刷新');
  await page.getByText(/已读取修订 4/).waitFor();
  assert.equal(await shape.inputValue(), 'ramp');
  await shape.selectOption('main');
  assert.ok(
    await page.getByRole('button', { name: /保存修订 4/ }).isEnabled(),
    'editing just a shape must set dirty',
  );
  await shape.selectOption('ramp');
  page.on('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '删除进口' }).first().click();
  const detached = await save(4);
  for (const p of detached.placements) {
    assert.equal(p.junctionId, first);
    assert.ok(!('approachId' in p));
  }
  await click('方向标志');
  await approach.first().selectOption({ index: 1 });
  await click('路口进口车道');
  await page.getByRole('button', { name: '删除路口' }).first().click();
  const cleared = await save(5);
  for (const p of cleared.placements) {
    assert.ok(!('junctionId' in p));
    assert.ok(!('approachId' in p));
  }
  assert.deepEqual(errors, []);
  console.log(
    'PASS: Edge + isolated upload, manifest/report imports, draft/publish, semantic review, road and shape selection, ground Y, load failure and cascading unbind',
  );
} finally {
  if (errors.length) console.error(errors);
  await browser?.close();
  process.env = before;
  assert.equal(path.dirname(fixture), path.resolve(tmpdir()));
  assert.ok(path.basename(fixture).startsWith('yct-signage-browser-'));
  await rm(fixture, { recursive: true, force: true });
}
