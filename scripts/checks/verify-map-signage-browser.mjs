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
  YCT_MAP_SIGNAGE_IMAGE_DIR: path.join(fixture, 'assets'),
  YCT_SESSION_STORE_PATH: path.join(fixture, 'sessions.json'),
  YCT_EVENT_OUTBOX_STORE_PATH: path.join(fixture, 'events.json'),
  YCT_POI_SUBMISSION_IMAGE_UPLOAD_DIR: path.join(fixture, 'poi'),
};
const origin = 'http://127.0.0.1:32123';
const worldId = 'lindong-overworld';
const errors = [];
const saves = [];
let browser;
try {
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
      if (p === '/api/map/markers') return route.fulfill({ json: { snapshot: { markers: [] } } });
      if (p === '/api/map/spatial-profile')
        return route.fulfill({ json: { profile: { worldId, defaultY: 64 } } });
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
    await page
      .getByLabel(/离线清单/)
      .setInputFiles({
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
  assert.deepEqual(errors, []);
  console.log(
    'PASS: Edge + isolated actual upload, preview, confirmation, draft, publish, public GET and duplicate rejection',
  );
} finally {
  if (errors.length) console.error(errors);
  await browser?.close();
  process.env = before;
  assert.equal(path.dirname(fixture), path.resolve(tmpdir()));
  assert.ok(path.basename(fixture).startsWith('yct-signage-browser-'));
  await rm(fixture, { recursive: true, force: true });
}
