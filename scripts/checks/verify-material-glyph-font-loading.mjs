/**
 * 物料工作台 Canvas 字形度量的字体分片派发用例（issue #148）。
 *
 * 背景：字体按 unicode-range 分片后，`document.fonts.ready` 只等待「当前已在加载」的字体，
 * 不会替某个还没出现在版面上的生僻字触发它所在分片的下载。浏览器端因此约定：
 * - 测量时未命中分片的字符进入待加载集合；
 * - 调用方每次渲染后取走待加载字符，`await document.fonts.load` 后重算一次；
 * - 源字体没有的字形登记 `not-in-cmap`，继续用回退度量，不再反复派发。
 *
 * 本用例锁住两条回归：
 * 1. 「先渲染、后到生僻字」（数据来源异步到达）时必须能再次派发，不能只消费一次；
 * 2. 加载完成前的度量必须是回退系数，加载完成后必须切到 Canvas 实测宽度。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

const loadedCharacters = new Set();
const loadCalls = [];
let loadAddsCharacters = true;

globalThis.document = {
  createElement() {
    return {
      getContext() {
        return {
          font: '',
          measureText(text) {
            // 已加载字符量出 100px（advance = 1），未加载字符量出 62px 以便区分两套系数。
            const ready = [...text].every((character) => loadedCharacters.has(character));
            return { width: ready ? 100 : 62 };
          },
        };
      },
    };
  },
  fonts: {
    check(_spec, text) {
      return [...text].every((character) => loadedCharacters.has(character));
    },
    async load(spec, text) {
      loadCalls.push({ spec, text });
      if (loadAddsCharacters) {
        for (const character of text) {
          loadedCharacters.add(character);
        }
      }
      return [];
    },
  },
};

const {
  createBrowserMaterialGlyphAssets,
  ensureMaterialGlyphFonts,
  getMaterialGlyphFallbackRegistry,
  takePendingHarmonyCharacters,
} = await import('../../apps/web/lib/material-glyph-browser-assets.ts');

test('先渲染、后到生僻字：加载完第一批后，异步数据带来的新字符仍会被派发', async () => {
  const assets = createBrowserMaterialGlyphAssets();
  assert.deepEqual(takePendingHarmonyCharacters(), []);

  // 首帧：分片未命中 → 登记待加载，并用回退系数（CJK 1em / 拉丁 0.62em）
  assert.equal(assets.getCharacterMetric('harmony-bold', '驿').advance, 1);
  assert.equal(assets.getCharacterMetric('harmony-bold', 'A').advance, 0.62);
  assert.deepEqual(takePendingHarmonyCharacters().sort(), ['A', '驿']);
  assert.deepEqual(takePendingHarmonyCharacters(), [], '取走后应清空，避免重复加载');

  const first = await ensureMaterialGlyphFonts(['驿', 'A']);
  assert.equal(first.loaded, 2);
  assert.equal(loadCalls[0].spec, '700 100px "HarmonyOS Sans SC"');
  assert.equal(loadCalls[0].text, '驿A');

  // 分片到位后同一字重改用 Canvas 实测宽度
  assert.equal(assets.getCharacterMetric('harmony-bold', '驿').advance, 1);
  assert.equal(assets.getCharacterMetric('harmony-bold', 'A').advance, 1);
  assert.deepEqual(takePendingHarmonyCharacters(), [], '已命中分片的字符不再派发');

  // 异步数据后到的新字（例如后加载的站点名）：必须能再次派发
  assets.getCharacterMetric('harmony-bold', '龘');
  assert.deepEqual(takePendingHarmonyCharacters(), ['龘']);
});

test('源字体没有的字形：登记 not-in-cmap，按回退度量且不再反复派发', async () => {
  loadAddsCharacters = false;
  const assets = createBrowserMaterialGlyphAssets();

  assert.equal(assets.getCharacterMetric('harmony-bold', '龘').advance, 1);
  assert.deepEqual(takePendingHarmonyCharacters(), ['龘']);

  const { loaded, unresolved } = await ensureMaterialGlyphFonts(['龘']);
  assert.equal(loaded, 0);
  assert.deepEqual(unresolved, ['龘']);
  assert.deepEqual(getMaterialGlyphFallbackRegistry(), [
    { character: '龘', codepoint: 'U+9F98', reason: 'not-in-cmap' },
  ]);

  // 已登记缺字继续用回退度量，且不再进入待加载集合（避免每个渲染周期重复请求）
  assert.equal(assets.getCharacterMetric('harmony-bold', '龘').advance, 1);
  assert.deepEqual(takePendingHarmonyCharacters(), []);
  loadAddsCharacters = true;
});
