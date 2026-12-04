import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseQiuwenCaptureMetadata,
  formatQiuwenImageDate,
  qiuwenMetroPageMatchesCity,
} from '../src/railway.mjs';

test('明确另一城市的消歧义标题不借简介中的目标城市通过验证', () => {
  assert.equal(
    qiuwenMetroPageMatchesCity(
      { title: '人民广场站（上海）', extract: '上海地铁车站，与北京地铁车站采用相似设计。' },
      '北京',
    ),
    false,
  );
  assert.equal(
    qiuwenMetroPageMatchesCity({ title: '人民广场站（上海）', extract: '上海地铁车站。' }, '上海'),
    true,
  );
  assert.equal(
    qiuwenMetroPageMatchesCity(
      { title: '人民广场站（地铁站）', extract: '上海地铁车站。' },
      '上海',
    ),
    true,
  );
});

test('所有容器的原始拍摄时间优先于创建时间', () => {
  const meta = parseQiuwenCaptureMetadata({
    extmetadata: { DateTime: { value: '2020-01-01' } },
    metadata: [{ name: 'CreateDate', value: '2018:01:01 10:00:00' }],
    commonmetadata: [{ name: 'DateTimeOriginal', value: '2011:02:03 12:00:00' }],
  });
  assert.equal(meta.captureDate, '2011-02-03');
  assert.equal(meta.captureDateType, 'capture');
});

test('创建日期类型不会被格式化器重标成拍摄类型', () => {
  const ext = parseQiuwenCaptureMetadata({
    extmetadata: { CreateDate: { value: '2010-04-05' } },
    timestamp: '2025-01-01T00:00:00Z',
  });
  assert.equal(ext.captureDate, '2010-04-05');
  assert.equal(ext.captureDateSource, 'extmetadata.CreateDate');
  assert.equal(ext.captureDateType, 'creation');
  const meta = parseQiuwenCaptureMetadata({
    metadata: [{ name: 'CreateDate', value: '2011:02:03 12:00:00' }],
  });
  assert.equal(
    formatQiuwenImageDate({
      imageCaptureDate: meta.captureDate,
      imageCaptureDateSource: meta.captureDateSource,
      imageCaptureDateType: meta.captureDateType,
    }).type,
    'creation',
  );
  assert.equal(formatQiuwenImageDate({ imageUpdatedAt: '2026-01-01T00:00:00Z' }).type, 'upload');
});
