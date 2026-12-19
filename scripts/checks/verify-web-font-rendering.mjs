#!/usr/bin/env node
/**
 * 渲染后缺字检测（issue #148 Step 5）——**本地 / 预发工具，不是 CI 或生产门禁**。
 *
 * 构建期的 verify-web-font-subsets.mjs 只能证明「源字体有、分片也有」，
 * 不能证明页面真的按 unicode-range 命中了分片。本脚本在真实浏览器里：
 * 1. 等页面 DOMContentLoaded + load，再等 document.fonts.ready（不依赖 networkidle，
 *    生产环境的轮询/长连接会让 networkidle 永远等不到）；
 * 2. 遍历可见文本节点，按计算样式的字重逐字符执行 document.fonts.check；
 * 3. 用 manifest 的 unicode-range 覆盖表交叉判定，把结果分成三类：
 *    - in-cmap-not-rendered：字体有该字形但页面没命中分片/没加载 → 阻断；
 *    - not-in-cmap：源字体本身没有该字形，子集化无法解决 → 登记，不阻断；
 *    - ok。
 *
 * 局限（不要当成生产可用门禁）：
 * - 依赖外部 Playwright 与浏览器，仓库与 CI 都不内置；
 * - 面向回环地址，生产环境需要鉴权/数据，本脚本不处理登录态；
 * - 字体超限判定以 **响应体实际字节**（`response.body()`）为准，不读 `content-length`：
 *   分块编码（chunked）/ HTTP2 下该头可能缺失或与解压后体积不一致；
 *   若只关心「是否命中分片」，以 `document.fonts.check` + manifest 覆盖表为准。
 *
 * 仓库不直接依赖 Playwright，沿用 scripts/visual-regression/capture-controls.mjs 的
 * PLAYWRIGHT_MODULE_PATH 注入方式（可选 PLAYWRIGHT_CHANNEL / PLAYWRIGHT_EXECUTABLE_PATH）。
 *
 * 用法：
 *   pnpm --filter @yct/web exec next dev -p 3333
 *   PLAYWRIGHT_MODULE_PATH=<playwright> node scripts/checks/verify-web-font-rendering.mjs
 *
 * 环境变量：
 *   YCT_TEST_BASE_URL     本地服务地址，默认 http://127.0.0.1:3333（仅允许回环地址）
 *   YCT_FONT_ROUTES       逗号分隔的路由，默认 /、/services/telegraph、/map、/services/transit-materials
 *   YCT_FONT_REPORT       报告输出路径，默认 .screenshots/font-render-report.json
 *   YCT_FONT_REQUIRE_SUBSETS=1  同时断言不再请求 >100KB 的 HarmonyOS/Telegraph .ttf/.otf
 *                              （按响应体字节，不看 content-length）
 */
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const workspaceRoot = resolve(import.meta.dirname, '..', '..');
const manifestPath = join(
  workspaceRoot,
  'apps',
  'web',
  'app',
  'fonts',
  'generated',
  'manifest.json',
);
const baseUrl = process.env.YCT_TEST_BASE_URL || 'http://127.0.0.1:3333';
const reportPath = process.env.YCT_FONT_REPORT || '.screenshots/font-render-report.json';
const routes = (
  process.env.YCT_FONT_ROUTES || '/,/services/telegraph,/map,/services/transit-materials'
)
  .split(',')
  .map((route) => route.trim())
  .filter(Boolean);
const requireSubsets = process.env.YCT_FONT_REQUIRE_SUBSETS === '1';
const viewports = [
  { name: 'mobile', width: 390, height: 844 },
  { name: 'desktop', width: 1440, height: 900 },
];
const allowedFamilies = new Set([
  'HarmonyOS Sans SC',
  'Telegraph Handwriting',
  'Telegraph Dot Matrix',
]);

if (!['localhost', '127.0.0.1', '[::1]'].includes(new URL(baseUrl).hostname)) {
  throw new Error('只允许对回环地址做字体渲染检测');
}

function readCoverage() {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(
      `读取字体分片 manifest 失败，请先运行 pnpm fonts:web:sync：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const coverage = new Map();
  for (const family of manifest.families ?? []) {
    const familyCoverage = new Map();
    for (const weight of family.weights ?? []) {
      const codePoints = new Set();
      for (const chunk of weight.chunks ?? []) {
        for (const token of chunk.unicodeRange.split(',')) {
          const match = /^U\+([0-9A-Fa-f]+)(?:-([0-9A-Fa-f]+))?$/.exec(token.trim());
          if (!match) {
            continue;
          }
          const start = Number.parseInt(match[1], 16);
          const end = match[2] ? Number.parseInt(match[2], 16) : start;
          for (let codePoint = start; codePoint <= end; codePoint += 1) {
            codePoints.add(codePoint);
          }
        }
      }
      familyCoverage.set(weight.weight, { codePoints, chunks: weight.chunks ?? [] });
    }
    coverage.set(family.family, familyCoverage);
  }
  return coverage;
}

async function loadPlaywright(spec) {
  if (isAbsolute(spec) || spec.includes('\\')) {
    const stats = statSync(spec);
    if (stats.isDirectory()) {
      const pkg = JSON.parse(readFileSync(join(spec, 'package.json'), 'utf8'));
      const entry = pkg.module || pkg.main || 'index.js';
      return import(pathToFileURL(join(spec, entry)).href);
    }
    return import(pathToFileURL(spec).href);
  }
  return import(spec);
}

/** 把 computed font-weight 归一到 @font-face 声明的字重区间键。 */
function weightBucket(weight) {
  const numeric = Number.parseInt(weight, 10);
  if (Number.isNaN(numeric)) {
    return null;
  }
  if (numeric <= 400) {
    return '400';
  }
  if (numeric <= 600) {
    return '500 600';
  }
  return '700 900';
}

function coverageFor(coverage, family, weight) {
  const weights = coverage.get(family);
  if (!weights) {
    return null;
  }
  if (family !== 'HarmonyOS Sans SC') {
    return weights.get('400') ?? null;
  }
  return weights.get(weightBucket(weight) ?? '400') ?? null;
}

/** 在浏览器里采集可见文本节点的字符与计算字体，并做 document.fonts.check。 */
function collectGlyphChecks() {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const pending = [];
  const seen = new Set();
  let node = walker.nextNode();
  while (node) {
    const text = node.nodeValue ?? '';
    const parent = node.parentElement;
    if (parent && text.trim()) {
      const style = getComputedStyle(parent);
      const visible =
        style.visibility !== 'hidden' &&
        style.display !== 'none' &&
        parent.getClientRects().length > 0;
      const family = style.fontFamily.split(',')[0]?.replace(/["']/g, '').trim();
      if (visible && family) {
        for (const character of text) {
          const codePoint = character.codePointAt(0);
          if (codePoint === undefined || /\s/u.test(character)) {
            continue;
          }
          const key = `${family}|${style.fontWeight}|${codePoint}`;
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          pending.push({
            family,
            weight: style.fontWeight,
            codePoint,
            loaded: document.fonts.check(`${style.fontWeight} 16px "${family}"`, character),
          });
        }
      }
    }
    node = walker.nextNode();
  }
  return pending;
}

const coverage = readCoverage();
const modulePath = process.env.PLAYWRIGHT_MODULE_PATH || 'playwright';
let playwrightModule;
try {
  playwrightModule = await loadPlaywright(modulePath);
} catch {
  console.error(
    '未找到 Playwright。请设置 PLAYWRIGHT_MODULE_PATH 指向已安装的 playwright 模块（见 docs/PHASE3_CSS_SPLIT_PLAN.md）。',
  );
  process.exit(2);
}
const playwright = playwrightModule.default ?? playwrightModule;
const { chromium } = playwright;

const browser = await chromium.launch({
  headless: true,
  channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
  executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
});

const records = [];
const blocking = [];
const registered = new Map();
const oversizedFontRequests = [];

try {
  for (const viewport of viewports) {
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
    });
    for (const route of routes) {
      const page = await context.newPage();
      page.on('response', async (response) => {
        const request = response.request();
        if (request.resourceType() !== 'font') {
          return;
        }
        const url = response.url();
        if (!/\.(ttf|otf)(\?|$)/i.test(url)) {
          return;
        }
        // 以响应体实际字节为准：分块编码/HTTP2 下 content-length 可能缺失或与解压后不一致。
        let bytes = 0;
        try {
          bytes = (await response.body()).length;
        } catch {
          return;
        }
        if (bytes > 100 * 1024 && /harmonyos|telegraph/i.test(url)) {
          oversizedFontRequests.push({ route, viewport: viewport.name, url, bytes });
        }
      });
      await page.goto(new URL(route, baseUrl).href, {
        waitUntil: 'domcontentloaded',
        timeout: 60000,
      });
      await page.waitForLoadState('load', { timeout: 30000 }).catch(() => {});
      await page.evaluate(() => document.fonts.ready.then(() => undefined));
      await page.waitForTimeout(1000);
      const checks = await page.evaluate(collectGlyphChecks);
      for (const item of checks) {
        if (!allowedFamilies.has(item.family)) {
          continue;
        }
        const familyCoverage = coverageFor(coverage, item.family, item.weight);
        if (!familyCoverage) {
          continue;
        }
        const inCmap = familyCoverage.codePoints.has(item.codePoint);
        const klass = item.loaded ? 'ok' : inCmap ? 'in-cmap-not-rendered' : 'not-in-cmap';
        records.push({
          route,
          viewport: viewport.name,
          family: item.family,
          weight: item.weight,
          codepoint: `U+${item.codePoint.toString(16).toUpperCase().padStart(4, '0')}`,
          klass,
        });
        if (klass === 'in-cmap-not-rendered') {
          blocking.push(records.at(-1));
        }
        if (klass === 'not-in-cmap') {
          const key = `${item.family}|${records.at(-1).codepoint}`;
          registered.set(key, (registered.get(key) ?? 0) + 1);
        }
      }
      await page.close();
    }
    await context.close();
  }
} finally {
  await browser.close();
}

mkdirSync(dirname(resolve(reportPath)), { recursive: true });
writeFileSync(
  resolve(reportPath),
  `${JSON.stringify(
    {
      baseUrl,
      routes,
      viewports: viewports.map((viewport) => viewport.name),
      generatedAt: new Date().toISOString(),
      blockingCount: blocking.length,
      notInCmap: [...registered.keys()],
      oversizedFontRequests,
      records,
    },
    null,
    2,
  )}\n`,
  'utf8',
);

console.log(`渲染缺字报告已写入 ${resolve(reportPath)}。`);
console.log(
  `in-cmap-not-rendered：${blocking.length}；not-in-cmap（已登记）：${registered.size}。`,
);
if (registered.size > 0) {
  console.log('not-in-cmap 清单（源字体无此字形，子集化无法解决，按回退字体度量并登记）：');
  for (const key of [...registered.keys()].slice(0, 40)) {
    console.log(`  ${key}`);
  }
}
if (requireSubsets && oversizedFontRequests.length > 0) {
  console.error(
    `存在 ${oversizedFontRequests.length} 个 >100KB 的 HarmonyOS/Telegraph 原始字体请求：`,
  );
  for (const item of oversizedFontRequests.slice(0, 10)) {
    console.error(`  ${item.viewport} ${item.route} ${item.url} (${item.bytes} 字节)`);
  }
}
if (blocking.length > 0 || (requireSubsets && oversizedFontRequests.length > 0)) {
  process.exit(1);
}
