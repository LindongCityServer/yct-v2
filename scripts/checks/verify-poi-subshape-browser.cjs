// Uses an external Playwright installation and an isolated loopback fixture.
const assert = require('node:assert/strict');
const { createRequire } = require('node:module');
const { createServer } = require('node:http');
const path = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE_PATH || 'playwright');
const webRequire = createRequire(path.resolve('apps/web/package.json'));
const esbuild = createRequire(require.resolve('tsx/package.json'))('esbuild');

(async () => {
  const bundle = await esbuild.build({
    nodePaths: [path.resolve('apps/web/node_modules')],
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
        import React, {useState} from ${JSON.stringify(webRequire.resolve('react'))};
        import {createRoot} from ${JSON.stringify(webRequire.resolve('react-dom/client'))};
        import {RegionGeometryWorkspace, PoiStandaloneGeometryWorkspace, createPoiGeometryDraft, buildMapGeometryFromDraft} from './apps/web/components/admin-poi-panel';
        const samples = {
          rectangle: {type:'Rectangle',bounds:{minX:10,minZ:20,maxX:50,maxZ:60}},
          polygon: {type:'Polygon',coordinates:[[[10,20],[50,20],[50,60],[10,60],[10,20]]]},
          line: {type:'LineString',coordinates:[[10,20],[50,20],[50,60]],shapeMeta:{direction:'forward',roadRole:'main'}},
          polygonHole: {type:'Polygon',coordinates:[[[0,0],[100,0],[100,100],[0,100],[0,0]],[[10,10],[20,10],[20,20],[10,20],[10,10]],[[40,40],[50,40],[50,50],[40,50],[40,40]]]},
          multiPolygonHole: {type:'MultiPolygon',coordinates:[[[[0,0],[100,0],[100,100],[0,100],[0,0]],[[10,10],[20,10],[20,20],[10,20],[10,10]]],[[[200,0],[300,0],[300,100],[200,100],[200,0]]]],shapeRoles:['add','subtract']}
        };
        function Fixture() {
          const [kind,setKind]=useState('rectangle');
          const [epoch,setEpoch]=useState(0);
          const [draft,setDraft]=useState(()=>createPoiGeometryDraft(samples.rectangle));
          const reset=next=>{setKind(next);setDraft(createPoiGeometryDraft(samples[next]));setEpoch(e=>e+1);};
          const result=buildMapGeometryFromDraft(draft);
          return <>
            <nav>{Object.keys(samples).map(key=><button key={key} onClick={()=>reset(key)}>Reset {key}</button>)}</nav>
            <section data-testid="workspace" key={epoch}>
              {kind==='line' ? <PoiStandaloneGeometryWorkspace contextMarkers={[]} draft={draft} entityLabel="测试道路" fallbackLineDirection="both" roadRoleSupported onChange={setDraft} onPointYChange={()=>{}} pointYText="" showCoordinateY={false} showGroupStructureActions tilePreviewConfig={{}}/> : <RegionGeometryWorkspace draft={draft} entityLabel="测试区域" onChange={setDraft} tilePreviewConfig={{}}/>}
            </section>
            <output data-testid="model">{JSON.stringify({draft,result})}</output>
          </>;
        }
        createRoot(document.getElementById('root')).render(<Fixture/>);`,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    define: {
      'process.env.NODE_ENV': '"production"',
      'process.env': '{}',
    },
  });
  const html = `<html lang="zh-CN"><head><meta charset="utf-8"><style>
    body{font:14px sans-serif;margin:12px}nav{display:flex;gap:12px}button{min-height:28px}section{max-width:1400px}.poi-visual-stage{height:300px;width:800px}.poi-visual-stage svg{max-height:300px;max-width:800px}.poi-visual-layer-panel{width:600px}.poi-visual-layer-row{display:flex;gap:8px}.poi-visual-layer-row-actions{display:flex;gap:6px}.poi-visual-rail-proxy{display:none}output{display:block;white-space:pre-wrap;word-break:break-all}
    </style></head><body><div id="root"></div><script>${bundle.outputFiles[0].text}</script></body></html>`;
  const server = createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const context = await browser.newContext({ viewport: { width: 1600, height: 1200 } });
    const base = `http://127.0.0.1:${server.address().port}`;
    const unexpectedRequests = [];
    await context.route('**/*', async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== base) {
        unexpectedRequests.push(url.origin);
        await route.abort();
      } else if (url.pathname.startsWith('/api/')) {
        await route.fulfill({
          contentType: 'application/json',
          body: '{"items":[],"accountStatus":"anonymous"}',
        });
      } else {
        await route.continue();
      }
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => {
      errors.push(error.message);
      console.error('Fixture page error:', error.message);
    });
    page.on('dialog', (dialog) => dialog.accept());
    await page.goto(base);
    const model = async () => JSON.parse(await page.getByTestId('model').textContent());
    const rootRows = () => page.locator('.poi-visual-layer-tree > li > .poi-visual-layer-row');
    const reset = async (kind) => {
      await page.getByRole('button', { name: `Reset ${kind}`, exact: true }).click();
      await page.waitForFunction(
        (expected) =>
          JSON.parse(document.querySelector('output').textContent).draft.type === expected,
        {
          rectangle: 'Rectangle',
          polygon: 'Polygon',
          line: 'LineString',
          polygonHole: 'Polygon',
          multiPolygonHole: 'MultiPolygon',
        }[kind],
      );
    };
    for (const [kind, type, addLabel, field] of [
      ['rectangle', 'MultiRectangle', '添加矩形', 'rectangles'],
      ['polygon', 'MultiPolygon', '添加多边形', 'coordinates'],
    ].filter(
      ([kind]) =>
        !process.env.YCT_SUBSHAPE_FIXTURE_KIND || kind === process.env.YCT_SUBSHAPE_FIXTURE_KIND,
    )) {
      await reset(kind);
      const original = (await model()).result.geometry;
      await page
        .locator('.poi-visual-layer-footer')
        .getByRole('button', { name: addLabel, exact: true })
        .click();
      await page.waitForFunction(
        (expected) =>
          JSON.parse(document.querySelector('output').textContent).result.geometry?.type ===
          expected,
        type,
      );
      const added = (await model()).result.geometry;
      assert.equal(added[field].length, 2);
      assert.deepEqual(
        added[field][0],
        kind === 'rectangle' ? original.bounds : original.coordinates,
      );
      const second = added[field][1];
      await rootRows().nth(1).getByRole('button', { name: '上移', exact: true }).click();
      assert.deepEqual((await model()).result.geometry[field], [second, added[field][0]]);
      await rootRows().nth(0).getByRole('button', { name: '下移', exact: true }).click();
      assert.deepEqual((await model()).result.geometry[field], added[field]);
      await rootRows().nth(1).getByRole('button', { name: '移除', exact: true }).click();
      const removed = (await model()).result.geometry;
      assert.equal(removed[field].length, 1);
      assert.deepEqual(removed[field][0], added[field][0]);
      assert.deepEqual((await model()).result.error, undefined);
      console.log(
        `PASS ${kind}: single-to-multi append, reorder both ways, delete and serialized draft`,
      );
    }
    await reset('polygonHole');
    const singleHole = (await model()).result.geometry.coordinates;
    assert.equal(
      await rootRows().nth(0).getByRole('button', { name: '移除', exact: true }).isDisabled(),
      true,
    );
    assert.equal(
      await rootRows().nth(0).getByRole('button', { name: '下移', exact: true }).isDisabled(),
      true,
    );
    assert.equal(
      await rootRows().nth(1).getByRole('button', { name: '上移', exact: true }).isDisabled(),
      true,
    );
    await rootRows().nth(2).getByRole('button', { name: '上移', exact: true }).click();
    assert.deepEqual((await model()).result.geometry.coordinates, [
      singleHole[0],
      singleHole[2],
      singleHole[1],
    ]);
    await rootRows().nth(1).getByRole('button', { name: '移除', exact: true }).click();
    assert.deepEqual((await model()).result.geometry.coordinates, [singleHole[0], singleHole[1]]);
    await reset('multiPolygonHole');
    const multiHole = (await model()).result.geometry;
    assert.equal(
      await rootRows().nth(1).getByRole('button', { name: '上移', exact: true }).isDisabled(),
      true,
    );
    await rootRows().nth(0).getByRole('button', { name: '下移', exact: true }).click();
    assert.deepEqual((await model()).result.geometry.coordinates, [
      multiHole.coordinates[1],
      multiHole.coordinates[0],
    ]);
    assert.deepEqual((await model()).result.geometry.shapeRoles, ['subtract', 'add']);
    await rootRows().nth(1).getByRole('button', { name: '移除', exact: true }).click();
    assert.deepEqual((await model()).result.geometry.coordinates, [multiHole.coordinates[1]]);
    assert.deepEqual((await model()).result.geometry.shapeRoles, ['subtract']);
    console.log(
      'PASS polygon holes: outer ring protected, inner rings reorder independently, whole-shape reorder/delete keeps roles and holes',
    );
    await reset('line');
    await page
      .locator('.poi-visual-layer-footer')
      .getByRole('button', { name: '添加线', exact: true })
      .click();
    await page.waitForFunction(
      () =>
        JSON.parse(document.querySelector('output').textContent).draft.type === 'MultiLineString',
    );
    await rootRows().nth(1).locator('.poi-visual-layer-group').dblclick();
    const inspector = page.getByRole('complementary', { name: '属性检查器' });
    const selectWithOption = (value) =>
      inspector.locator('select').filter({ has: page.locator(`option[value="${value}"]`) });
    await selectWithOption('reverse').selectOption('reverse');
    await selectWithOption('ramp').selectOption('ramp');
    await page
      .locator('.poi-visual-layer-footer')
      .getByRole('button', { name: '添加点', exact: true })
      .click();
    await inspector.getByRole('checkbox').check();
    let lineModel = await model();
    assert.equal(lineModel.result.geometry.coordinates[1].length, 3);
    assert.equal(lineModel.result.error, undefined);
    assert.deepEqual(lineModel.result.geometry.shapeMeta[1], {
      direction: 'reverse',
      isLoop: true,
      roadRole: 'ramp',
    });
    await rootRows().nth(1).getByRole('button', { name: '上移', exact: true }).click();
    lineModel = await model();
    assert.equal(lineModel.result.geometry.shapeMeta[0].direction, 'reverse');
    assert.equal(lineModel.result.geometry.shapeMeta[0].roadRole, 'ramp');
    assert.equal(lineModel.result.geometry.shapeMeta[0].isLoop, true);
    await rootRows().nth(0).getByRole('button', { name: '移除', exact: true }).click();
    lineModel = await model();
    assert.equal(lineModel.result.geometry.coordinates.length, 1);
    assert.equal(lineModel.result.geometry.shapeMeta[0].direction, 'forward');
    assert.equal(lineModel.result.geometry.shapeMeta[0].roadRole ?? 'main', 'main');
    assert.equal(lineModel.result.error, undefined);
    assert.deepEqual(errors, []);
    assert.deepEqual(unexpectedRequests, []);
    console.log(
      `PASS line: append, per-line direction/loop/road role, metadata follows reorder/delete; browser ${browser.version()}`,
    );
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
