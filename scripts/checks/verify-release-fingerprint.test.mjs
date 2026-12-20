import assert from 'node:assert/strict';
import test from 'node:test';
import { sortFingerprintPaths } from '../release-manifest.mjs';
import { decideFingerprintGate, pickBaseRef } from './verify-release-fingerprint.mjs';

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
  assert.equal(
    decideFingerprintGate({ stored, actual, releaseNotesChanged: false, force: true }).status,
    'failed',
  );
  assert.equal(
    decideFingerprintGate({ stored: actual, actual, releaseNotesChanged: false, force: true })
      .status,
    'ok',
  );
});

test('缺少 sourceFingerprint 时失败而不是跳过', () => {
  const result = decideFingerprintGate({ stored: null, actual, releaseNotesChanged: true });
  assert.equal(result.status, 'failed');
});

test('push 到 main 用 event.before 作为基线，不再因 main...HEAD 为空而跳过', () => {
  const before = 'c60a44b51bbf44e834008c611205ae200d54c4ce';
  assert.deepEqual(pickBaseRef({ pushBefore: before, pullBase: '' }), {
    base: before,
    forced: false,
  });
  // 新分支 / 首次推送：before 全零 → 强制校验，避免假绿。
  assert.equal(pickBaseRef({ pushBefore: '0'.repeat(40) }).forced, true);
  // PR：优先 GITHUB_BASE_REF；都没有时回退 origin/main。
  assert.equal(pickBaseRef({ pullBase: 'main' }).base, 'origin/main');
  assert.equal(pickBaseRef({}).base, 'origin/main');
  // 显式 --base 最高优先级。
  assert.equal(
    pickBaseRef({ explicit: 'origin/release/2.34.1', pushBefore: before }).base,
    'origin/release/2.34.1',
  );
});

test('源码指纹路径排序固定为码点序，不依赖运行环境 locale', () => {
  const paths = ['a/b.ts', 'A/c.ts', 'a-c.ts', 'Z.ts', 'ä.ts'];
  // 码点序：A(65) < Z(90) < a-c(97,45) < a/b(97,47) < ä(228)。
  assert.deepEqual(sortFingerprintPaths(paths), ['A/c.ts', 'Z.ts', 'a-c.ts', 'a/b.ts', 'ä.ts']);
  // 同一输入重复排序结果稳定（指纹计算依赖它保持确定性）。
  assert.deepEqual(sortFingerprintPaths(paths), sortFingerprintPaths([...paths]));
});
