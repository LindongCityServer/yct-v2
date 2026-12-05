/** Offline regressions: OpenMap data literals, safe scalar concatenation, and Lanzhou indexing. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  JsLiteralParseError,
  parseJsAssignmentLiteral,
  parseJsLiteral,
} from '../../apps/web/lib/js-literal';
import { buildMetroCrossCityCityIndexFromSources } from '../../apps/web/lib/openmap-metro-query';

let passed = 0;
function check(name: string, verify: () => void) {
  verify();
  passed += 1;
  console.log(`✅ ${name}`);
}

check('兰州距离：字符串与数字字面量+拼接且左结合', () => {
  assert.deepEqual(
    parseJsLiteral('["约" + 1287, "约" + 10 + "千", 10 + "千", "约" + 2.5 + "千"]'),
    ['约1287', '约10千', '10千', '约2.5千'],
  );
  assert.equal(parseJsLiteral('1 + 2 + "千"'), '3千');
  assert.equal(parseJsLiteral('"约" + 1 + 2'), '约12');
  assert.equal(parseJsLiteral('"约" + (1 + 2)'), '约3');
  assert.equal(parseJsLiteral('("约" + 10) + "千"'), '约10千');
  assert.equal(parseJsLiteral("'约' + 10 + `千`"), '约10千');
});

check('原数字四则运算与拼接组合保留优先级', () => {
  assert.equal(parseJsLiteral('1 + 2 * 3'), 7);
  assert.equal(parseJsLiteral('(1 + 2) * 3'), 9);
  assert.equal(parseJsLiteral('12 / 3 / 2'), 2);
  assert.equal(parseJsLiteral('10 - 3 - 2'), 5);
  assert.equal(parseJsLiteral('10 % 3 + -2 * (+3)'), -5);
  assert.equal(parseJsLiteral('7 / 5.4'), 7 / 5.4);
  assert.equal(parseJsLiteral('"约" + 10 * 2 + "千"'), '约20千');
  assert.equal(parseJsLiteral('10 - 3 + "千"'), '7千');
  assert.equal(parseJsLiteral('1e2 + 0x10 + "米"'), '116米');
  assert.equal(parseJsLiteral('"约" /* distance */ + 2 * /* scale */ 5 + "千" // tail'), '约10千');
  assert.equal(parseJsLiteral('"车站" // ordinary string comment'), '车站');
  assert.deepEqual(parseJsLiteral('["M1" //comment\n]'), ['M1']);
  assert.deepEqual(parseJsLiteral('["约" /*comment*/ + 1287]'), ['约1287']);
  assert.equal(parseJsLiteral('12 /*before division*/ / /*after division*/ 3 //tail\n / 2'), 2);
});

check('完整对象/数组解析，不把字符串中的+或注释误认为表达式', () => {
  assert.deepEqual(
    parseJsAssignmentLiteral(
      `
    const linesData = [{
      id: 'M1', scale: 7 / 5.4, // numeric arithmetic remains numeric
      distances: [889, '约' + 1287, '约' + 10 + '千'],
      name: '1+2', website: 'https://example.test/a+b', note: '/* + */',
      enabled: true, missing: null,
    }];
  `,
      'linesData',
    ),
    [
      {
        id: 'M1',
        scale: 7 / 5.4,
        distances: [889, '约1287', '约10千'],
        name: '1+2',
        website: 'https://example.test/a+b',
        note: '/* + */',
        enabled: true,
        missing: null,
      },
    ],
  );
});

check('不允许数字运算对字符串做隐式转换，不拓展为任意JS解释器', () => {
  for (const expression of [
    '"2" * 3',
    '2 / "2"',
    '"2" - 1',
    '"2" % 1',
    '+"2"',
    '-"2"',
    '"约" + true',
    'null + "约"',
  ]) {
    assert.throws(() => parseJsLiteral(expression), JsLiteralParseError, expression);
  }
});

check('拒绝变量/调用/属性/构造器/模板插值，不能执行或读取外部值', () => {
  for (const expression of [
    '"约" + amount',
    '"约" + read()',
    '"约" + globalThis.secret',
    '"约" + (() => 1)()',
    '"约" + (globalThis.called = 1)',
    '"约".constructor',
    '"约"["constructor"]',
    '"约".toString()',
    '1 + Math.max(1, 2)',
    '1 + new Number(2)',
    '`约${globalThis.secret}`',
  ]) {
    assert.throws(() => parseJsLiteral(expression), JsLiteralParseError, expression);
    assert.throws(
      () =>
        parseJsAssignmentLiteral(`const linesData = [{distances: [${expression}]}];`, 'linesData'),
      JsLiteralParseError,
      expression,
    );
  }
  assert.equal(parseJsLiteral('`约\\${literal}`'), '约${literal}');
});

check('拒绝不完整表达式而非静默返回前一字面量', () => {
  for (const expression of ['"约" +', '1 +', '"约" + (2 * 3', '"约" + 2 +', '"约" 2']) {
    assert.throws(() => parseJsLiteral(expression), JsLiteralParseError, expression);
  }
});

check('兰州形态精简fixture可生成车站与线路索引', () => {
  const stationsSource = `const stationsData = {
    M101: {type: 'dot', x: 0, y: 0, cn: '东岗', en: 'DONGGANG'},
    M102: {type: 'tsf', x: 1, y: 1, cn: '东方红广场'},
    S101: {type: 'dot', x: 2, y: 2, cn: '兰州'}, S102: {type: 'dot', x: 3, y: 3, cn: '中川机场'},
  };`;
  const linesSource = `const linesData = [
    {id: 'M1', name: '1号线', color: '#0080bc', stationIds: ['M101', 'M102'], distances: ['约' + 1287]},
    {id: 'S1', name: '中川城际', color: '#ffb6c1', stationIds: ['S101', 'S102'], distances: ['约' + 10 + '千']},
  ];`;
  const index = buildMetroCrossCityCityIndexFromSources({
    city: { id: 'lanzhou', name: '兰州', stationCount: 4, available: true },
    stationsSource,
    linesSource,
  });
  assert.deepEqual(
    index.lines.map((line) => line.name),
    ['1号线', '中川城际'],
  );
  assert.deepEqual(
    index.stations.map((station) => station.name),
    ['东岗', '东方红广场', '兰州', '中川机场'],
  );
  assert.deepEqual(
    index.stations[0]?.lines.map((line) => line.name),
    ['1号线'],
  );
});

// 本地真实上游源可选验证：不联网，CI仅依赖上面固定fixture。
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const realLinesPath = resolve(repoRoot, 'tmp/demo/upstream-lanzhou-lines.js');
const realStationsPath = resolve(repoRoot, 'tmp/demo/upstream-lanzhou-stations.js');
if (existsSync(realLinesPath) && existsSync(realStationsPath)) {
  check('真实兰州源：原样解析所有距离，并建立非空车站/线路索引', () => {
    const linesSource = readFileSync(realLinesPath, 'utf8');
    const stationsSource = readFileSync(realStationsPath, 'utf8');
    const lines = parseJsAssignmentLiteral(linesSource, 'linesData') as Array<
      Record<string, unknown>
    >;
    const stations = parseJsAssignmentLiteral(stationsSource, 'stationsData') as Record<
      string,
      unknown
    >;
    assert.ok(lines.length > 0);
    assert.ok(Object.keys(stations).length > 0);
    const distances = lines.flatMap((line) =>
      Array.isArray(line.distances) ? line.distances : [],
    );
    assert.ok(distances.includes('约1287'));
    assert.ok(distances.includes('约10千'));
    const index = buildMetroCrossCityCityIndexFromSources({
      city: {
        id: 'lanzhou',
        name: '兰州',
        stationCount: Object.keys(stations).length,
        available: true,
      },
      stationsSource,
      linesSource,
    });
    assert.ok(index.stations.length > 0);
    assert.ok(index.lines.some((line) => line.name === '1号线'));
    assert.ok(index.stations.some((station) => station.name === '东岗'));
    console.log(
      `   真实源 ${lines.length} lines / ${Object.keys(stations).length} stations → 索引 ${index.lines.length} lines / ${index.stations.length} stations`,
    );
  });
}
console.log(`JS literal checks passed: ${passed}`);
