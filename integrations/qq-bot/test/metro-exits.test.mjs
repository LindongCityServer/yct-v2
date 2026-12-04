import assert from 'node:assert/strict';
import test from 'node:test';
import { handleMetroCommand } from '../src/metro.mjs';
import { buildQqBotCardSvg, normalizeCard } from '../src/card-renderer.mjs';

// 真实源样本：2026-12-04 CGo OpenMap 沈阳青年大街 A 口。
// https://centralgo.site/dev/openmap/city/shenyang/data_exits.js
const exit = {
  code: 'A',
  description: '青年大街路东/大西路路北',
  landmarks: ['大西路', '沈阳百联购物中心及比优特超市', '商会总部大厦'],
  facilities: [{ symbolIcon: 'elevator', description: '无障碍电梯（地面—站厅）' }],
  accessible: true,
  orientation: 'NE',
  status: 'open',
};

test('主站卡设施摘要与单出口卡完整资料贯通', async () => {
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '沈阳 青年大街',
    config: { yct: { baseUrl: 'http://localhost:3300' } },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        kind: 'station',
        city: { name: '沈阳' },
        station: { name: '青年大街', lines: [], exits: [exit] },
      }),
    }),
  });
  assert.deepEqual(result.card.exits.items[0].facilities, ['无障碍电梯（地面—站厅）']);
  const card = normalizeCard(result.card);
  assert.deepEqual(card.exits.items[0].landmarks, exit.landmarks);
  const svg = buildQqBotCardSvg(card);
  assert.doesNotMatch(svg, /无障碍电梯/);
  assert.match(svg, /data-facility-icon="elevator"/);
  assert.deepEqual(result.card.exits.items[0].facilityIcons, ['elevator']);
  assert.match(svg, /出口详情：\/地铁 出口 沈阳 青年大街 A/);
  assert.ok(!svg.includes(exit.description), '主站卡应简洁展示编号与设施');
  const detail = await handleMetroCommand({
    command: 'metrostation',
    args: '出口 沈阳 青年大街 A',
    config: { yct: { baseUrl: 'http://localhost:3300' } },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        kind: 'station',
        city: { name: '沈阳' },
        station: { name: '青年大街', lines: [], exits: [exit] },
      }),
    }),
  });
  assert.equal(detail.card.type, 'metro-exit');
  const detailSvg = buildQqBotCardSvg(normalizeCard(detail.card));
  for (const text of [exit.description, '无障碍电梯（地面—站厅）', ...exit.landmarks]) {
    assert.ok(detailSvg.includes(text), `出口卡缺少 ${text}`);
  }
  assert.match(detailSvg, /<image x="600"[^>]*width="72" height="72"/);
  assert.match(detailSvg, /data-facility-icon="elevator"/);
  assert.doesNotMatch(detailSvg, />方位<|>NE</);
  assert.equal([...detailSvg.matchAll(/data-landmark-bullet=/g)].length, 3);
  const badge = typeof detailSvg === 'undefined' ? svg : detailSvg;
  assert.match(badge, />A<\/text>/);
});

test('缺少出口数据不伪造资料；reserved不误写为停用', () => {
  const base = { type: 'metro-station', city: '沈阳', name: '车站', lines: [] };
  const missing = buildQqBotCardSvg({ ...base, exits: { available: false, count: 0, items: [] } });
  assert.doesNotMatch(missing, />出入口|地标：|设施：/);
  const reserved = buildQqBotCardSvg({
    ...base,
    exits: { count: 1, items: [{ code: 'A', status: 'reserved' }] },
  });
  assert.doesNotMatch(reserved, /预留/);
  assert.doesNotMatch(reserved, /停用|暂停使用/);
});

test('出口编号后缀按邻居规则下标，设施图标与说明不串位', async () => {
  const result = await handleMetroCommand({
    command: 'metrostation',
    args: '出口 沈阳 青年大街 A1',
    config: { yct: { baseUrl: 'http://localhost:3300' } },
    fetchImpl: async () => ({
      ok: true,
      json: async () => ({
        kind: 'station',
        city: { name: '沈阳' },
        station: {
          name: '青年大街',
          lines: [],
          exits: [
            {
              ...exit,
              code: 'A1',
              facilities: [
                { description: '未知设施' },
                { symbolIcon: 'elevator', description: '第二项电梯' },
              ],
            },
          ],
        },
      }),
    }),
  });
  assert.deepEqual(result.card.facilityIcons, ['unknown', 'elevator']);
  const svg = buildQqBotCardSvg(normalizeCard(result.card));
  assert.equal([...svg.matchAll(/data-facility-icon=/g)].length, 1);
  const badge = typeof detailSvg === 'undefined' ? svg : detailSvg;
  assert.match(badge, />A<tspan[^>]*dy="[\d.]+">1<\/tspan>/);
});

test('出口无效编号、无数据、空参数均返回说明而不伪造卡片', async () => {
  for (const [args, exits] of [
    ['出口 沈阳 青年大街 Z', [exit]],
    ['出口 沈阳 青年大街 A', []],
    ['出口', []],
  ]) {
    const result = await handleMetroCommand({
      command: 'metrostation',
      args,
      config: { yct: { baseUrl: 'http://localhost:3300' } },
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          kind: 'station',
          city: { name: '沈阳' },
          station: { name: '青年大街', lines: [], exits },
        }),
      }),
    });
    assert.ok(result.reply);
    assert.notEqual(result.card?.type, 'metro-exit');
  }
});

test('POI、物料、地铁站二维码区域使用相同布局', () => {
  const cards = [
    { type: 'poi', label: '地点', shareUrl: 'https://example.com', date: '' },
    { type: 'signage', title: '物料', eyebrow: '', headline: '', subline: '', date: '' },
    { type: 'metro-station', city: '沈阳', name: '青年大街', lines: [] },
  ];
  for (const card of cards) {
    const svg = buildQqBotCardSvg(card);
    assert.match(svg, /<rect x="600"[^>]*width="72" height="72" rx="4"/);
  }
});
