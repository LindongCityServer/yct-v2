import assert from 'node:assert/strict';
import test from 'node:test';
import { decideFingerprintGate } from './verify-release-fingerprint.mjs';

const stored = 'a'.repeat(64);
const actual = 'b'.repeat(64);

test('未改发布清单时跳过（普通功能 PR 不应被指纹拖红）', () => {
  const result = decideFingerprintGate({ stored, actual, releaseNotesChanged: false });
  assert.equal(result.status, 'skipped');
});

test('改了发布清单且指纹一致时通过', () => {
  const result = decideFingerprintGate({
    stored: actual,
    actual,
    releaseNotesChanged: true,
  });
  assert.equal(result.status, 'ok');
});

test('改了发布清单但重签后又被改动时失败', () => {
  const result = decideFingerprintGate({ stored, actual, releaseNotesChanged: true });
  assert.equal(result.status, 'failed');
});

test('--force 在未改发布清单时也强制校验', () => {
  assert.equal(decideFingerprintGate({ stored, actual, releaseNotesChanged: false, force: true }).status, 'failed');
  assert.equal(
    decideFingerprintGate({ stored: actual, actual, releaseNotesChanged: false, force: true }).status,
    'ok',
  );
});

test('缺少 sourceFingerprint 时失败而不是跳过', () => {
  const result = decideFingerprintGate({ stored: null, actual, releaseNotesChanged: true });
  assert.equal(result.status, 'failed');
});
