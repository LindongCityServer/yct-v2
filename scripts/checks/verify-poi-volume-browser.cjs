// Uses an externally installed Playwright, like the other browser checks in this repository.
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
        import {PoiVolumeHeightEditor} from './apps/web/components/poi-volume-height-editor';
        import {PoiAreaKindSelect} from './apps/web/components/poi-area-kind-select';
        function Fixture() {
          const [bounds,setBounds]=useState([{minY:64,maxY:68}]);
          const [valid,setValid]=useState(true);
          const [saved,setSaved]=useState(null);
          const [areaKind,setAreaKind]=useState(undefined);
          return <>
            <PoiAreaKindSelect value={areaKind} onChange={setAreaKind}/>
            <form onSubmit={e=>{e.preventDefault();if(valid)setSaved(bounds);}}>
              <PoiVolumeHeightEditor bounds={bounds} onChange={setBounds} onValidityChange={setValid}/>
              <button type="submit">Save</button>
            </form>
            <button onClick={()=>setBounds([{minY:64,maxY:68},{minY:64,maxY:84}])}>Multi</button>
            <button onClick={()=>setBounds([{minY:-3.5,maxY:0.25}])}>Reset</button>
            <output data-testid="model">{JSON.stringify({bounds,valid,saved,areaKind})}</output>
          </>;
        }
        createRoot(document.getElementById('root')).render(<Fixture/>);`,
    },
    bundle: true,
    write: false,
    platform: 'browser',
    format: 'iife',
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
  });
  const html = `<html><body><div id="root"></div><script>${bundle.outputFiles[0].text}</script></body></html>`;
  const server = createServer((_, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8');
    response.end(html);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  let browser;
  try {
    browser = await chromium.launch({ channel: 'msedge', headless: true });
    const page = await browser.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(`http://127.0.0.1:${server.address().port}`);
    const bottom = page.getByLabel('体块底部 Y', { exact: true });
    const height = page.getByLabel('体块高度', { exact: true });
    const top = page.getByLabel('体块顶部 Y', { exact: true });
    const save = page.getByRole('button', { name: 'Save', exact: true });
    const model = async () => JSON.parse(await page.getByTestId('model').textContent());
    assert.equal(await height.inputValue(), '4');
    await height.fill('20');
    assert.equal(await top.inputValue(), '84');
    assert.deepEqual((await model()).bounds, [{ minY: 64, maxY: 84 }]);
    await bottom.fill('');
    await page.waitForFunction(
      () => JSON.parse(document.querySelector('output').textContent).valid === false,
    );
    assert.equal(await bottom.inputValue(), '');
    assert.equal(await height.inputValue(), '');
    assert.equal(await top.inputValue(), '84');
    await bottom.pressSequentially('128');
    assert.equal(await bottom.inputValue(), '128');
    assert.equal(await top.inputValue(), '84');
    assert.equal(await height.inputValue(), '-44');
    assert.equal((await model()).valid, false);
    await save.click();
    assert.equal((await model()).saved, null, 'invalid range must not save');
    await top.fill('200');
    await page.waitForFunction(
      () => JSON.parse(document.querySelector('output').textContent).valid === true,
    );
    await save.click();
    assert.deepEqual((await model()).saved, [{ minY: 128, maxY: 200 }]);
    await height.fill('20');
    assert.equal(await top.inputValue(), '148');
    await save.click();
    assert.deepEqual((await model()).saved, [{ minY: 128, maxY: 148 }]);
    await bottom.fill('140');
    assert.equal(await top.inputValue(), '148', 'editing bottom must not move top');
    assert.equal(await height.inputValue(), '8');
    assert.equal((await model()).valid, true);
    await page.getByRole('button', { name: 'Multi', exact: true }).click();
    assert.equal(await page.getByLabel('形状 2 顶部 Y', { exact: true }).inputValue(), '84');
    await page.getByLabel('全部形状统一高度', { exact: true }).fill('10');
    await page.getByRole('button', { name: '应用到全部形状', exact: true }).click();
    assert.deepEqual((await model()).bounds, [
      { minY: 64, maxY: 74 },
      { minY: 64, maxY: 74 },
    ]);
    await page.getByLabel('形状 2 高度', { exact: true }).fill('20');
    assert.equal(await page.getByLabel('形状 2 顶部 Y', { exact: true }).inputValue(), '84');
    assert.deepEqual((await model()).bounds, [
      { minY: 64, maxY: 74 },
      { minY: 64, maxY: 84 },
    ]);
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    // 外部重置为单形状：标签回到不带序号的单形状文案（多形状时才显示「形状 N …」）。
    assert.equal(await page.getByLabel('体块底部 Y', { exact: true }).inputValue(), '-3.5');
    assert.equal(await page.getByLabel('体块高度', { exact: true }).inputValue(), '3.75');
    assert.equal(await page.getByLabel('体块顶部 Y', { exact: true }).inputValue(), '0.25');
    assert.equal((await model()).valid, true);
    await page.getByRole('button', { name: '院落（平面）', exact: true }).click();
    assert.equal((await model()).areaKind, 'courtyard');
    await page.getByRole('button', { name: '楼栋（挤出）', exact: true }).click();
    assert.equal((await model()).areaKind, 'building');
    await page.getByRole('button', { name: '自动', exact: true }).click();
    assert.equal((await model()).areaKind, undefined);
    assert.deepEqual(errors, []);
    console.log(
      'POI volume browser checks passed: clear/retype, height drives only the top, invalid save blocked, per-shape preservation, uniform height, area kind, external reset and decimals.',
    );
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
