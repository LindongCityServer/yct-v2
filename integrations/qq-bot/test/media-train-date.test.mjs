import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clearJourneyCaches, handleJourneyCommand } from '../src/railjourney.mjs';
import {
  clearRailwayCache,
  handleRailwayCommand,
  loadTrainModelCoverForCarType,
} from '../src/railway.mjs';

beforeEach(clearRailwayCache);
const json = (body) => ({ ok: true, status: 200, json: async () => body });
function mockMedia({ special = false, missingCapture = false } = {}) {
  const calls = [];
  const fetchImpl = async (raw) => {
    const url = new URL(raw);
    calls.push(url);
    if (url.hostname === 'images.test')
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'image/jpeg' },
        arrayBuffer: async () => Buffer.from('photo'),
      };
    if (url.pathname.includes('getTrainMain'))
      return json({
        success: true,
        data: {
          car: 'CR400BF',
          runner: '上海客运段',
          timetable: [
            {
              trainCode: 'G1',
              station: '北京南',
              stationTelecode: 'VNP',
              day: 0,
              arrive: '06:30',
              depart: '06:30',
              runTime: 0,
            },
            {
              trainCode: 'G1',
              station: '上海虹桥',
              stationTelecode: 'AOH',
              day: 0,
              arrive: '11:30',
              depart: '11:30',
              runTime: 300,
            },
          ],
        },
      });
    if (url.searchParams.get('list') === 'search')
      return json({ query: { search: [{ title: '复兴号CR400BF型电力动车组' }] } });
    if (url.searchParams.get('prop') === 'imageinfo')
      return json({
        query: {
          pages: [
            {
              title: url.searchParams.get('titles'),
              imageinfo: [
                {
                  timestamp: '2025-12-22T08:00:00Z',
                  thumburl: 'https://images.test/unit.jpg',
                  url: 'https://images.test/unit.jpg',
                  descriptionurl: 'https://wiki.test/unit',
                  extmetadata: {
                    Artist: { value: '真实作者' },
                    LicenseShortName: { value: 'CC BY-SA 4.0' },
                    ...(missingCapture
                      ? {}
                      : { DateTimeOriginal: { value: '2017-05-23T23:30:00-08:00' } }),
                  },
                },
              ],
            },
          ],
        },
      });
    if (url.hostname === 'www.qiuwenbaike.cn')
      return json({
        query: {
          pages: [
            {
              title: '复兴号CR400BF型电力动车组',
              pageimage: 'main.jpg',
              thumbnail: { source: 'https://images.test/main.jpg' },
              fullurl: 'https://wiki.test/model',
              images: special ? [{ title: 'File:CR400BF-C-5162.jpg' }] : [],
            },
          ],
        },
      });
    return json({ success: true, data: [] });
  };
  return { fetchImpl, calls };
}
const config = {
  railway: { enabled: true, trainMedia: true, provider: 'railgo', ratePerGroupPerMin: 0 },
};

test('车型主图export供漫游使用时保留拍摄日期并命中缓存', async () => {
  const { fetchImpl, calls } = mockMedia();
  const cover = await loadTrainModelCoverForCarType({ config, fetchImpl, carType: 'CR400BF' });
  assert.ok(cover?.imageDataUri);
  assert.match(cover.imageCredit, /拍摄\/创建 2017-05-23/u);
  assert.doesNotMatch(cover.imageCredit, /2025-12-22/u);
  assert.equal(cover.imageCaptureDateType, 'capture');
  assert.equal(cover.imageCaptureDateSource, 'extmetadata.DateTimeOriginal');
  const count = calls.length;
  assert.deepEqual(
    await loadTrainModelCoverForCarType({ config, fetchImpl, carType: 'CR400BF' }),
    cover,
  );
  assert.equal(calls.length, count);
});

test('特殊车组文件图使用自己的metadata，缺失metadata明确fallback上传日期', async () => {
  const { fetchImpl, calls } = mockMedia({ special: true, missingCapture: true });
  const cover = await loadTrainModelCoverForCarType({
    config,
    fetchImpl,
    carType: 'CR400BF',
    unit: 'CR400BF-C-5162',
  });
  assert.ok(cover?.imageDataUri);
  assert.match(cover.imageCredit, /上传\/版本 2025-12-22/u);
  assert.equal(cover.photoTitle, 'CR400BF-C-5162.jpg');
  assert.equal(cover.imageSourceUrl, 'https://wiki.test/unit');
  assert.ok(calls.some((url) => url.searchParams.get('titles') === 'File:CR400BF-C-5162.jpg'));
});

test('实际铁路漫游journeyStatus消费者在车型封面署名保留拍摄日期', async () => {
  clearJourneyCaches();
  const dir = mkdtempSync(join(tmpdir(), 'media-journey-'));
  try {
    const { fetchImpl: mediaFetch } = mockMedia();
    const journeyConfig = {
      ...config,
      weather: { city: '北京' },
      journey: { statePath: join(dir, 'state.json') },
    };
    const fetchImpl = async (raw, options) => {
      const url = String(raw);
      if (url.includes('bigScreen/queryTrainByStation'))
        return json({
          data: [
            {
              station_train_code: 'G200',
              start_time: '10:20',
              arrive_time: '----',
              start_station_name: '北京南',
              end_station_name: '济南西',
              train_style: 'CR400BF',
              start_train_date: '20261201',
            },
          ],
        });
      if (url.includes('getTrainMain'))
        return json({
          success: true,
          data: {
            car: 'CR400BF',
            timetable: [
              {
                station: '北京南',
                stationTelecode: 'VNP',
                arrive: '10:20',
                depart: '10:20',
                day: 0,
                stopTime: 0,
              },
              {
                station: '济南西',
                stationTelecode: 'JGK',
                arrive: '12:10',
                depart: '12:10',
                day: 0,
                stopTime: 0,
              },
            ],
          },
        });
      return mediaFetch(raw, options);
    };
    const context = {
      kind: 'group',
      groupId: 'media-date-journey',
      userId: 'u1',
      userName: '测试员',
      role: 'member',
    };
    const common = { config: journeyConfig, context, fetchImpl, random: () => 0 };
    const started = await handleJourneyCommand({
      ...common,
      command: 'journeyStart',
      now: Date.parse('2026-12-01T02:00:00Z'),
    });
    assert.equal(started.handled, true);
    const status = await handleJourneyCommand({
      ...common,
      command: 'journeyStatus',
      now: Date.parse('2026-12-01T03:00:00Z'),
    });
    assert.equal(status.card?.type, 'train', status.reply);
    assert.ok(status.card.imageDataUri);
    assert.match(status.card.imageCredit, /拍摄\/创建 2017-05-23/u);
    assert.doesNotMatch(status.card.imageCredit, /2025-12-22/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    clearJourneyCaches();
  }
});

test('真实车次handler的车型主图署名使用拍摄日期而非上传日期', async () => {
  const { fetchImpl } = mockMedia();
  const result = await handleRailwayCommand({
    command: 'train',
    args: 'G1',
    config,
    fetchImpl,
    now: Date.parse('2026-12-01T00:00:00Z'),
  });
  assert.equal(result.card?.type, 'train', result.reply);
  assert.ok(result.card.imageDataUri);
  assert.match(result.card.imageCredit, /拍摄\/创建 2017-05-23/u);
  assert.doesNotMatch(result.card.imageCredit, /2025-12-22/u);
});
