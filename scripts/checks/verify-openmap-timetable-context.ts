/** Offline regressions for the safe port of CGo OpenMap timetable date rules. */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  OPENMAP_TIMETABLE_RULE_REVISION,
  resolveOpenMapTimetableContext,
  selectOpenMapTimetableTimes,
} from '../../apps/web/lib/openmap-timetable-context';
import { parseJsAssignmentLiteral } from '../../apps/web/lib/js-literal';
import pinned from '../../apps/web/lib/openmap-timetable-rules.snapshot.json';

let passed = 0;
function check(name: string, verify: () => void) {
  verify();
  passed += 1;
  console.log(`✅ ${name}`);
}
const context = (cityId: string, now: string) => resolveOpenMapTimetableContext({ cityId, now });

check('UTC midnight boundary uses the Beijing calendar date and weekday', () => {
  const friday = context('beijing', '2026-12-04T15:59:59.999Z');
  const saturday = context('beijing', '2026-12-04T16:00:00.000Z');
  assert.equal(friday.date, '2026-12-04');
  assert.equal(friday.dayType, 'workday');
  assert.equal(saturday.date, '2026-12-05');
  assert.equal(saturday.dayType, 'restday');
  assert.equal(saturday.dayTypeSource, 'weekday');
  assert.equal(saturday.timeZone, 'Asia/Shanghai');
  assert.equal(saturday.season, undefined);
});

check('Changchun is winter in April; Shenyang is summer from April', () => {
  assert.equal(context('changchun', '2027-04-01T00:00:00+08:00').season, 'winter');
  assert.equal(context('shenyang', '2027-04-01T00:00:00+08:00').season, 'summer');
  assert.equal(context('changchun', '2027-04-30T15:59:59Z').season, 'winter');
  assert.equal(context('changchun', '2027-04-30T16:00:00Z').season, 'summer');
  assert.equal(context('changchun', '2027-10-31T15:59:59Z').season, 'summer');
  assert.equal(context('shenyang', '2027-10-31T16:00:00Z').season, 'winter');
  assert.match(context('changchun', '2027-04-01').seasonSource!, /^pinned:/u);
});

check('2027 national holidays override weekdays and adjusted Sundays are workdays', () => {
  const holiday = context('changchun', '2027-01-01T12:00:00+08:00');
  const adjusted = context('changchun', '2027-01-31T12:00:00+08:00');
  assert.equal(holiday.dayType, 'restday');
  assert.equal(holiday.dayTypeSource, 'national-calendar');
  assert.equal(adjusted.dayType, 'workday');
  assert.equal(adjusted.dayTypeSource, 'national-calendar');
  assert.match(
    adjusted.calendarSource,
    new RegExp(`^pinned:${OPENMAP_TIMETABLE_RULE_REVISION}:`, 'u'),
  );
});

check('Dalian pinned 2026 calendar covers holidays and adjusted weekend workdays', () => {
  const holiday = context('dalian', '2026-02-16T12:00:00+08:00');
  const adjusted = context('dalian', '2026-01-04T12:00:00+08:00');
  assert.equal(holiday.dayType, 'restday');
  assert.equal(holiday.dayTypeSource, 'city-calendar');
  assert.equal(adjusted.dayType, 'workday');
  assert.equal(adjusted.dayTypeSource, 'city-calendar');
  assert.match(adjusted.calendarSource, /DALIAN_TIMETABLE_CALENDAR$/u);
  assert.equal(adjusted.season, undefined);
  assert.equal(context('beijing', '2026-01-04T12:00:00+08:00').dayType, 'restday');
});

check('city flat date arrays override national calendar and workday wins overlaps', () => {
  const timetableSource = `const DALIAN_TIMETABLE_CALENDAR = {
    holidayDates: ['2027-01-01', '2027-01-31'],
    workdayDates: ['2027-01-01'],
  };`;
  const januaryFirst = resolveOpenMapTimetableContext({
    cityId: 'dalian',
    now: '2027-01-01',
    timetableSource,
  });
  const januaryLast = resolveOpenMapTimetableContext({
    cityId: 'dalian',
    now: '2027-01-31',
    timetableSource,
  });
  assert.equal(januaryFirst.dayType, 'workday');
  assert.equal(januaryLast.dayType, 'restday');
  assert.equal(januaryFirst.dayTypeSource, 'city-calendar');
  assert.match(januaryFirst.calendarSource, /^runtime:/u);
});

check('year-record calendars work inside wrapped functions and fall through when unmatched', () => {
  const timetableSource = `(() => {
    const DALIAN_TIMETABLE_CALENDAR = { holidayDates: { '2028': ['2028-02-01'] }, workdayDates: {} };
  })();`;
  const overridden = resolveOpenMapTimetableContext({
    cityId: 'dalian',
    now: '2028-02-01',
    timetableSource,
  });
  assert.equal(overridden.dayType, 'restday');
  assert.equal(overridden.dayTypeSource, 'city-calendar');
  const national = resolveOpenMapTimetableContext({
    cityId: 'dalian',
    now: '2027-01-31',
    timetableSource,
  });
  assert.equal(national.dayType, 'workday');
  assert.equal(national.dayTypeSource, 'national-calendar');
});

check(
  'runtime shared calendar replaces pinned national calendar without executing wrapper code',
  () => {
    const rendererSource = `(function () {
    throw new Error('MUST NOT EXECUTE');
    const NATIONAL_HOLIDAY_CALENDAR = {
      holidayDates: { '2028': ['2028-03-01'] }, workdayDates: { '2028': ['2028-01-02'] }
    };
  })();`;
    const holiday = resolveOpenMapTimetableContext({
      cityId: 'beijing',
      now: '2028-03-01',
      rendererSource,
    });
    assert.equal(holiday.dayType, 'restday');
    assert.equal(holiday.dayTypeSource, 'national-calendar');
    assert.match(holiday.calendarSource, /^runtime:/u);
    const adjusted = resolveOpenMapTimetableContext({
      cityId: 'beijing',
      now: '2028-01-02',
      rendererSource,
    });
    assert.equal(adjusted.dayType, 'workday');
    // An intentionally replaced upstream calendar must not mix in stale pinned dates.
    const removed = resolveOpenMapTimetableContext({
      cityId: 'beijing',
      now: '2027-01-01',
      rendererSource,
    });
    assert.equal(removed.dayType, 'workday');
    assert.equal(removed.dayTypeSource, 'weekday');
  },
);

check('cross-year season config follows upstream inclusive interval semantics', () => {
  const serviceSource = `(() => { const SEASON_CONFIG = { summerFrom: 11, summerTo: 3 }; })();`;
  for (const month of ['11', '12', '01', '03']) {
    const selected = resolveOpenMapTimetableContext({
      cityId: 'changchun',
      now: `2028-${month}-01`,
      serviceSource,
    });
    assert.equal(selected.season, 'summer');
    assert.match(selected.seasonSource!, /^runtime:/u);
  }
  assert.equal(
    resolveOpenMapTimetableContext({ cityId: 'changchun', now: '2028-04-01', serviceSource })
      .season,
    'winter',
  );
  assert.equal(
    resolveOpenMapTimetableContext({
      cityId: 'shenyang',
      now: '2028-04-01',
      serviceSource: 'const SEASON_CONFIG = {};',
    }).season,
    'summer',
  );
});

check('unknown years use weekday fallback instead of invented holiday arrangements', () => {
  const uncovered = context('dalian', '2030-01-01T12:00:00+08:00');
  assert.equal(uncovered.dayType, 'workday');
  assert.equal(uncovered.dayTypeSource, 'weekday');
  assert.equal(uncovered.calendarSource, 'weekday');
  assert.match(uncovered.nationalCalendarSource, /^pinned:/u);
  assert.equal(uncovered.source, 'CGo OpenMap');
  assert.equal(uncovered.ruleRevision, 'a498702a3a9fe6fc539bb6ea8818c3822b67a4f3');
});

check('executable or malformed assignments safely fall back to audited data', () => {
  const executableSource = `const NATIONAL_HOLIDAY_CALENDAR = (() => { throw new Error('MUST NOT EXECUTE'); })();`;
  assert.equal(
    resolveOpenMapTimetableContext({
      cityId: 'beijing',
      now: '2027-01-01',
      rendererSource: executableSource,
    }).dayType,
    'restday',
  );
  const malformed = resolveOpenMapTimetableContext({
    cityId: 'shenyang',
    now: '2027-04-01',
    rendererSource: 'const NATIONAL_HOLIDAY_CALENDAR = {holidayDates: {2027: ["2027-02-31"]}};',
    serviceSource: 'const SEASON_CONFIG = {summerFrom: 99, summerTo: 0};',
  });
  assert.match(malformed.nationalCalendarSource, /^pinned:/u);
  assert.match(malformed.seasonSource!, /^pinned:/u);
  assert.equal(malformed.season, 'summer');
  assert.throws(() => context('dalian', 'invalid date'), RangeError);
});

check(
  'select first/last applies day type then season, preserves variants and does not mutate',
  () => {
    const entry = Object.freeze({
      destination: '终点',
      first: '06:00',
      last: '22:00',
      firstWorkday: '06:10',
      firstRestday: '06:20',
      lastRestday: '22:20',
      firstSummer: '06:30',
      firstWinter: '',
      lastSummer: '22:30',
      lastWinter: '22:40',
    });
    const summer = selectOpenMapTimetableTimes(entry, { dayType: 'restday', season: 'summer' });
    assert.equal(summer.first, '06:30');
    assert.equal(summer.last, '22:30');
    assert.equal(summer.firstRestday, '06:20');
    assert.equal(summer.destination, '终点');
    assert.equal(entry.first, '06:00');
    assert.notEqual(summer, entry);
    const winter = selectOpenMapTimetableTimes(entry, { dayType: 'workday', season: 'winter' });
    assert.equal(winter.first, '06:10');
    assert.equal(winter.last, '22:40');
    const dayOnly = selectOpenMapTimetableTimes(entry, { dayType: 'restday' });
    assert.equal(dayOnly.first, '06:20');
    assert.equal(dayOnly.last, '22:20');
  },
);

const root = fileURLToPath(new URL('../..', import.meta.url));
const helperSource = readFileSync(
  resolve(root, 'apps/web/lib/openmap-timetable-context.ts'),
  'utf8',
);
check('helper never executes source text with eval, Function, vm or dynamic imports', () => {
  assert.doesNotMatch(
    helperSource,
    /\beval\s*\(|\bnew\s+Function\b|\bFunction\s*\(|\b(?:require|import)\s*\(|node:vm/u,
  );
});

// Optional exact comparison to the real audited upstream files downloaded by the lead.
// All required regressions above use committed literals/snapshot and work in CI offline.
const upstreamOption = process.argv.indexOf('--upstream');
const upstreamDirectory =
  upstreamOption < 0 ? resolve(root, 'tmp/demo') : process.argv[upstreamOption + 1];
assert.ok(
  upstreamDirectory,
  '--upstream requires a directory containing the four downloaded source files',
);
const realSources: Record<string, string> = {};
const auditSources = [
  ['upstream-timetable-renderer.js', pinned.nationalCalendar],
  ['upstream-dalian-timetable.js', pinned.cityCalendars.dalian],
  ['upstream-changchun-service.js', pinned.seasonConfigs.changchun],
  ['upstream-shenyang-service.js', pinned.seasonConfigs.shenyang],
] as const;
for (const [file, snapshot] of auditSources) {
  const filePath = resolve(upstreamDirectory, file);
  if (upstreamOption >= 0)
    assert.ok(existsSync(filePath), `Missing explicit upstream source: ${filePath}`);
  if (!existsSync(filePath)) continue;
  check(`audited upstream literal/hash matches pinned snapshot: ${file}`, () => {
    const raw = readFileSync(filePath);
    realSources[file] = raw.toString('utf8');
    assert.equal(createHash('sha256').update(raw).digest('hex'), snapshot.upstreamSha256);
    const { path: _path, variable, upstreamSha256: _hash, ...expected } = snapshot;
    assert.deepEqual(parseJsAssignmentLiteral(raw.toString('utf8'), variable), expected);
  });
}
if (auditSources.every(([file]) => realSources[file])) {
  check(
    'real wrapped upstream sources take the runtime path rather than silent pinned fallback',
    () => {
      const rendererSource = realSources['upstream-timetable-renderer.js'];
      const holiday = resolveOpenMapTimetableContext({
        cityId: 'beijing',
        now: '2027-01-01',
        rendererSource,
      });
      assert.equal(holiday.dayType, 'restday');
      assert.match(holiday.nationalCalendarSource, /^runtime:/u);
      assert.equal(holiday.calendarSource, holiday.nationalCalendarSource);
      const adjusted = resolveOpenMapTimetableContext({
        cityId: 'dalian',
        now: '2026-01-04',
        rendererSource,
        timetableSource: realSources['upstream-dalian-timetable.js'],
      });
      assert.equal(adjusted.dayType, 'workday');
      assert.match(adjusted.nationalCalendarSource, /^runtime:/u);
      assert.match(adjusted.cityCalendarSource!, /^runtime:/u);
      assert.equal(adjusted.calendarSource, adjusted.cityCalendarSource);
      for (const cityId of ['changchun', 'shenyang'] as const) {
        const season = resolveOpenMapTimetableContext({
          cityId,
          now: '2027-04-01',
          rendererSource,
          serviceSource: realSources[`upstream-${cityId}-service.js`],
        });
        assert.equal(season.season, cityId === 'changchun' ? 'winter' : 'summer');
        assert.match(season.nationalCalendarSource, /^runtime:/u);
        assert.match(season.seasonSource!, /^runtime:/u);
      }
    },
  );
}
console.log(
  `OpenMap timetable context: ${passed} passed, 0 failed (offline, no remote JavaScript execution).`,
);
