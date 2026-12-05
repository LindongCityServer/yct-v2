import assert from 'node:assert/strict';
import { buildOpenMapCityBundleFromSources } from '../../apps/web/lib/openmap-city-source';
import { buildMetroCityDataset, queryMetroStation } from '../../apps/web/lib/openmap-metro-query';

// CGo OpenMap a498702a / city/changchun/data_{stations,lines,timetable}.js:
// 1号线有21站（后6站未开通），首末班表只有北环城路至红嘴子的15行。
// 保留其真实行值；以简化几何复现含规划延伸导致整线时刻消失的问题。
const ids = Array.from({ length: 21 }, (_, i) => String(121 + i).padStart(4, '0'));
const stations = Object.fromEntries(
  ids.map((id, index) => [
    id,
    {
      type: index < 15 ? 'dot' : 'no',
      x: index,
      y: 0,
      cn:
        id === '0121'
          ? '北环城路'
          : id === '0127'
            ? '人民广场'
            : id === '0135'
              ? '红嘴子'
              : `车站${id}`,
    },
  ]),
);
const stationsSource = `const stationsData = ${JSON.stringify(stations)};`;
const linesSource = `const linesData = ${JSON.stringify([{ id: 'CCM01', name: '1号线', color: '#E50011', stationIds: ids }])};`;
const rows = [
  '5:50,22:35,22:05',
  '5:51,22:36,22:06',
  '5:54,22:39,22:09',
  '5:56,22:41,22:11',
  '5:57,22:43,22:13',
  '5:59,22:45,22:15',
  '6:02,22:48,22:18',
  '6:04,22:50,22:20',
  '6:06,22:55,22:25',
  '6:09,22:58,22:28',
  '6:11,23:00,22:30',
  '6:13,23:02,22:32',
  '6:16,23:04,22:34',
  '6:19,23:07,22:37',
  '6:21,23:09,22:39',
];
const reverseRows = [
  '5:46,23:06,22:36',
  '5:43,23:04,22:34',
  '5:41,23:02,22:32',
  '5:39,23:00,22:30',
  '5:38,22:58,22:28',
  '5:36,22:56,22:26',
  '5:33,22:53,22:23',
  '5:31,22:51,22:21',
  '5:29,22:48,22:18',
  '5:26,22:46,22:16',
  '5:24,22:44,22:14',
  '5:22,22:41,22:11',
  '5:19,22:39,22:09',
  '5:16,22:36,22:06',
  '5:15,22:35,22:05',
];
const now = new Date('2026-12-05T08:48:37+08:00');
const bundle = buildOpenMapCityBundleFromSources({
  city: { id: 'changchun', name: '长春' },
  files: { stations: stationsSource, lines: linesSource },
  sourceUrl: 'https://centralgo.site/dev/openmap/',
  now,
});
function dataset(firstRows = rows, lastRows = reverseRows) {
  return buildMetroCityDataset({
    city: { id: 'changchun', name: '长春' },
    stationsSource,
    linesSource,
    bundle,
    now,
    timetableSource: `const CHANGCHUN_TIMETABLE_DATA={}; ccLine("CCM01","line-last",${JSON.stringify(firstRows)},"line-first",${JSON.stringify(lastRows)});`,
  });
}
const data = dataset();
const result = queryMetroStation(data, '人民广场');
assert.ok(result.ok && result.kind === 'station');
if (result.ok && result.kind === 'station') {
  assert.equal(data.lineById.get('CCM01')?.stationIds.length, 21, '规划站仍保留在线路图');
  assert.deepEqual(
    result.station.timetable?.directions.map((row) => [
      row.lineName,
      row.destination,
      row.first,
      row.last,
    ]),
    [
      ['1号线', '红嘴子', '06:02', '22:18'],
      ['1号线', '北环城路', '05:33', '22:23'],
    ],
  );
  assert.equal(result.station.timetable?.context.date, '2026-12-05');
  assert.equal(result.station.timetable?.context.dayType, 'restday');
  assert.equal(result.station.timetable?.context.season, 'winter');
}
const planned = queryMetroStation(data, '车站0136');
assert.ok(
  planned.ok && planned.kind === 'station' && !planned.station.timetableAvailable,
  '不为未开通延伸伪造时刻',
);
const mismatch = queryMetroStation(
  dataset(rows.slice(0, -1), reverseRows.slice(0, -1)),
  '人民广场',
);
assert.ok(
  mismatch.ok && mismatch.kind === 'station' && !mismatch.station.timetableAvailable,
  '非尾部延伸造成的缺行仍拒绝错位对齐',
);
console.log(
  '早间验收回归通过：长春1号线21站/15行、人民广场双方向冬季首末班、规划站省略与错位保护。',
);
