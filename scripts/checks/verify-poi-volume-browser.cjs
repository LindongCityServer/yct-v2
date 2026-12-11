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
        function Fixture() {
          const [bounds,setBounds]=useState([{minY:64,maxY:68}]);
          const [valid,setValid]=useState(true);
          const [saved,setSaved]=useState(null);
          return <>
            <form onSubmit={e=>{e.preventDefault();if(valid)setSaved(bounds);}}>
              <PoiVolumeHeightEditor bounds={bounds} onChange={setBounds} onValidityChange={setValid}/>
              <button type="submit">Save</button>
            </form>
            <button onClick={()=>setBounds([{minY:64,maxY:68},{minY:64,maxY:84}])}>Multi</button>
            <button onClick={()=>setBounds([{minY:-3.5,maxY:0.25}])}>Reset</button>
            <output data-testid="model">{JSON.stringify({bounds,valid,saved})}</output>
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
    const top = page.getByLabel('体块顶部 Y', { exact: true });
    const model = async () => JSON.parse(await page.getByTestId('model').textContent());
    await bottom.fill('');
    await page.waitForFunction(
      () => JSON.parse(document.querySelector('output').textContent).valid === false,
    );
    assert.equal(await bottom.inputValue(), '');
    assert.equal(await top.inputValue(), '68');
    await bottom.pressSequentially('128');
    assert.equal(await bottom.inputValue(), '128');
    assert.equal(await top.inputValue(), '68');
    assert.equal((await model()).valid, false);
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    assert.equal((await model()).saved, null, 'invalid range must not save');
    await top.fill('200');
    await page.waitForFunction(
      () => JSON.parse(document.querySelector('output').textContent).valid === true,
    );
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    assert.deepEqual((await model()).saved, [{ minY: 128, maxY: 200 }]);
    await top.fill('60');
    assert.equal(await bottom.inputValue(), '128');
    assert.equal((await model()).valid, false);
    await page.getByRole('button', { name: 'Multi', exact: true }).click();
    await page.getByLabel('形状 1 底部 Y', { exact: true }).fill('65');
    assert.equal(await page.getByLabel('形状 2 顶部 Y', { exact: true }).inputValue(), '84');
    assert.deepEqual((await model()).bounds, [
      { minY: 65, maxY: 68 },
      { minY: 64, maxY: 84 },
    ]);
    await page.getByRole('button', { name: 'Reset', exact: true }).click();
    assert.equal(await bottom.inputValue(), '-3.5');
    assert.equal(await top.inputValue(), '0.25');
    assert.equal((await model()).valid, true);
    assert.deepEqual(errors, []);
    console.log(
      'POI volume browser checks passed: clear/retype, no swapping, invalid save blocked, per-shape preservation, external reset and decimals.',
    );
  } finally {
    await browser?.close();
    await new Promise((resolve) => server.close(resolve));
  }
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
