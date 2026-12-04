import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

// Test the source without replacing the shared generated card-renderer during parallel edits.
const webRequire = createRequire(new URL('../../../apps/web/package.json', import.meta.url));
const ts = webRequire('typescript');
const asModule = (text) =>
  `data:text/javascript;base64,${Buffer.from(
    ts.transpileModule(text, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
    }).outputText,
  ).toString('base64')}`;
const sourceUrl = new URL('../../../apps/web/lib/qq-bot-card.ts', import.meta.url);
const stickers = asModule(readFileSync(new URL('./qq-bot-fortune-stickers.ts', sourceUrl), 'utf8'));
const source = readFileSync(sourceUrl, 'utf8')
  .replace("'./qq-bot-fortune-stickers'", JSON.stringify(stickers))
  .replace(
    "'@resvg/resvg-js'",
    JSON.stringify(pathToFileURL(webRequire.resolve('@resvg/resvg-js')).href),
  );
const { normalizeCard, buildQqBotCardSvg } = await import(asModule(source));
const render = (properties) =>
  buildQqBotCardSvg(
    normalizeCard({
      type: 'metro-line',
      city: '测试',
      name: '测试线',
      color: '#123456',
      ...properties,
    }),
  );

for (const count of [1, 28, 40, 72, 101]) {
  test(`完整保留 ${count} 个站点并按长度分栏`, () => {
    const stations = Array.from({ length: count }, (_, index) => ({ name: `测试站${index + 1}` }));
    const svg = render({ stations });
    for (const station of stations)
      assert.ok(svg.includes(`>${station.name}</text>`), station.name);
    assert.doesNotMatch(svg, /中间.*站略|省略/u);
    const nodes = [...svg.matchAll(/<circle cx="([\d.]+)" cy="([\d.]+)" r="5" fill="#FFFFFF"/gu)];
    assert.equal(nodes.length, count);
    assert.equal(new Set(nodes.map((match) => match[1])).size, count > 54 ? 3 : count > 24 ? 2 : 1);
  });
}

test('超过三条换乘和超长线路名称全部显示且chip不越过右边界', () => {
  const labels = Array.from({ length: 8 }, (_, index) => `完整换乘线路${index + 1}号线`);
  labels.push('这是一条超过二十个汉字且需要在同一个换乘标签内部换行的完整线路名称');
  const card = normalizeCard({
    type: 'metro-line',
    stations: [{ name: '换乘站', transfer: labels }, { name: '后站' }],
  });
  assert.deepEqual(
    card.stations[0].transfer.map((chip) => chip.name),
    labels,
  );
  const svg = buildQqBotCardSvg(card);
  for (const label of labels.slice(0, -1)) assert.ok(svg.includes(`>${label}</text>`));
  const text = [...svg.matchAll(/<text[^>]*>([^<]*)<\/text>/gu)].map((match) => match[1]).join('');
  assert.ok(text.includes(labels.at(-1)), '长名称分行后仍保留全部字符');
  const chips = [
    ...svg.matchAll(/<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="8"/gu),
  ];
  assert.equal(chips.length, labels.length);
  assert.ok(new Set(chips.map((match) => match[2])).size > 1);
  for (const chip of chips) assert.ok(Number(chip[1]) + Number(chip[3]) <= 668);
  const nextY = Number(/<text x="[\d.]+" y="([\d.]+)"[^>]*>后站<\/text>/u.exec(svg)[1]);
  assert.ok(chips.every((chip) => Number(chip[2]) + Number(chip[4]) < nextY));
});

test('线路卡完全移除首末班标题、来源、时刻和缺数据说明', () => {
  for (const directions of [[], [{ destination: '终点', first: '06:00', last: '23:00' }]]) {
    const svg = render({
      stations: [{ name: '首站' }],
      timetableSource: '隐藏来源',
      timetableNote: '隐藏缺数据说明',
      directions,
    });
    assert.doesNotMatch(svg, /首末班|隐藏来源|隐藏缺数据说明|06:00|23:00/u);
  }
});

test('长线全部换乘站以最多四个并发补全，含末段和延伸段', async () => {
  const metroSource = readFileSync(new URL('../src/metro.mjs', import.meta.url), 'utf8');
  const start = metroSource.indexOf('async function hydrateLineTransferNames(');
  const end = metroSource.indexOf('\nasync function renderResolvedDetail', start);
  let active = 0;
  let peak = 0;
  const visited = [];
  const hydrate = new Function(
    'pickLineStations',
    'resolveStationTransferNames',
    `${metroSource.slice(start, end)}\nreturn hydrateLineTransferNames;`,
  )(
    (line) => line,
    async ({ stationName }) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setImmediate(resolve));
      visited.push(stationName);
      active -= 1;
      return [`${stationName}换乘线`];
    },
  );
  const stations = Array.from({ length: 80 }, (_, index) => ({
    name: `补全站${index}`,
    transfer: true,
    transferLines: [],
  }));
  const result = await hydrate({
    line: { stations },
    coverage: [{ extensionStations: ['延伸末站', '补全站0'] }],
  });
  assert.equal(visited.length, 81);
  assert.equal(result.size, 81);
  assert.deepEqual(result.get('补全站79'), ['补全站79换乘线']);
  assert.deepEqual(result.get('延伸末站'), ['延伸末站换乘线']);
  assert.ok(peak > 1 && peak <= 4);
});

const { inferOpenMapLoopDirection } = await import(
  asModule(
    readFileSync(
      new URL('../../../apps/web/lib/openmap-loop-direction.ts', import.meta.url),
      'utf8',
    ),
  )
);
test('OpenMap图坐标Y向南：面积正为顺时针，缺失退化不猜测', () => {
  const clockwise = [
    { x: 0, y: 0 },
    { x: 8, y: 0 },
    { x: 8, y: 6 },
    { x: 0, y: 6 },
  ];
  assert.equal(inferOpenMapLoopDirection(clockwise), 'clockwise');
  assert.equal(inferOpenMapLoopDirection([...clockwise].reverse()), 'counterclockwise');
  assert.equal(
    inferOpenMapLoopDirection(clockwise.map(({ x, y }) => ({ x: x + 1e8, y: y - 1e8 }))),
    'clockwise',
  );
  for (const points of [
    [],
    [undefined, ...clockwise],
    [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
      { x: 2, y: 2 },
    ],
    [{ x: NaN, y: 0 }, ...clockwise],
  ]) {
    assert.equal(inferOpenMapLoopDirection(points), 'unknown');
  }
});
for (const direction of ['clockwise', 'counterclockwise', 'unknown']) {
  for (const count of [6, 45, 72]) {
    test(`环线${count}站固定双栏 ${direction} 保留编号并连接上下弯线`, () => {
      const svg = render({
        isLoop: true,
        loopDirection: direction,
        stations: Array.from({ length: count }, (_, index) => ({ name: `环站${index + 1}` })),
      });
      const names = [...svg.matchAll(/<text x="([\d.]+)" y="([\d.]+)"[^>]*>环站(\d+)<\/text>/gu)];
      const split = Math.ceil(count / 2);
      const left = names.slice(0, split).map((match) => Number(match[3]));
      const right = names.slice(split).map((match) => Number(match[3]));
      const firstHalf = Array.from({ length: split }, (_, index) => index + 1);
      const secondHalf = Array.from({ length: count - split }, (_, index) => split + index + 1);
      assert.deepEqual(left, direction === 'clockwise' ? firstHalf.reverse() : firstHalf);
      assert.deepEqual(right, direction === 'clockwise' ? secondHalf : secondHalf.reverse());
      assert.equal(new Set(names.map((match) => match[1])).size, 2);
      for (const match of names) {
        const label = String(Number(match[3])).padStart(2, '0');
        assert.ok(svg.includes(`>${label}</text>`), `原编号 ${label}`);
      }
      assert.equal([...svg.matchAll(/data-loop-join="(?:top|bottom)"/gu)].length, 2);
      const firstNode = svg.search(/<circle cx="[\d.]+" cy="[\d.]+" r="5" fill="#FFFFFF"/u);
      assert.ok(svg.indexOf('data-loop-join="bottom"') < firstNode);
      assert.doesNotMatch(svg, /始发|终到/u);
    });
  }
}

for (const side of ['head', 'tail']) {
  test(`贯通${side}段连接本线且所有色线先于白圆点`, () => {
    const svg = render({
      stations: [{ name: '首站' }, { name: '末站' }],
      coverage: [
        {
          lineName: '支线',
          color: '#E4007F',
          side,
          extensionStations: ['延伸一', '延伸二'],
        },
      ],
    });
    const extension =
      /<line x1="([\d.]+)" y1="([\d.]+)" x2="[\d.]+" y2="([\d.]+)" stroke="#E4007F"/u.exec(svg);
    const main = /<line x1="[\d.]+" y1="([\d.]+)" x2="[\d.]+" y2="([\d.]+)" stroke="#123456"/u.exec(
      svg,
    );
    assert.ok(extension && main);
    assert.equal(
      side === 'head' ? extension[3] : extension[2],
      side === 'head' ? main[1] : main[2],
    );
    const firstNode = svg.search(/<circle cx="[\d.]+" cy="[\d.]+" r="5" fill="#FFFFFF"/u);
    assert.ok(extension.index < firstNode && main.index < firstNode);
  });
}
