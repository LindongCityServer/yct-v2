import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { sortFingerprintPaths } from '../release-manifest.mjs';
import {
  decideFingerprintGate,
  hasReleaseNotesChanges,
  pickBaseRef,
} from './verify-release-fingerprint.mjs';

const stored = 'a'.repeat(64);
const actual = 'b'.repeat(64);
const HISTORY_CUTOFF_SHA = 'b4bad24ce25e361c082015195585aad0f15d0057';

function git(cwd, ...args) {
  return execFileSync(
    'git',
    [
      '-c',
      'user.name=CI',
      '-c',
      'user.email=ci@example.com',
      '-c',
      'commit.gpgsign=false',
      ...args,
    ],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  ).trim();
}

function commitFile(repo, path, content, message) {
  const absolute = join(repo, path);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, content);
  git(repo, 'add', path);
  git(repo, 'commit', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

function releaseNotes(version) {
  return `${JSON.stringify(
    {
      schemaVersion: 1,
      historyCutoffSha: HISTORY_CUTOFF_SHA,
      releases: [
        {
          version,
          releasedAt: '2024-01-01T00:00:00.000Z',
          sourceFingerprint: 'a'.repeat(64),
          themes: ['web'],
          changes: [{ category: 'feat', breaking: false, summary: '测试发布' }],
        },
      ],
    },
    null,
    2,
  )}\n`;
}

/**
 * 构造 #169 的场景：旧 head 基于旧 main，force-push 后的新 head 基于新 main，
 * 而新 main 上多了别人的 release-notes.json 改动（#171）。
 */
function createRebasedPrScenario() {
  const repo = mkdtempSync(join(tmpdir(), 'yct-release-gate-'));
  git(repo, 'init', '--initial-branch=main');
  const oldMain = commitFile(
    repo,
    'apps/web/release-notes.json',
    releaseNotes('2.34.2'),
    'release: 2.34.2',
  );
  git(repo, 'switch', '-c', 'pr');
  const oldHead = commitFile(repo, 'apps/web/probe.ts', 'export const probe = 1;\n', 'feat: 提交 1');
  git(repo, 'switch', 'main');
  const newMain = commitFile(
    repo,
    'apps/web/release-notes.json',
    releaseNotes('2.34.3'),
    'release: 2.34.3 (#171)',
  );
  git(repo, 'switch', 'pr');
  git(repo, 'reset', '--hard', 'main');
  const newHead = commitFile(repo, 'apps/web/probe.ts', 'export const probe = 2;\n', 'feat: 提交 1');
  // 模拟 actions/checkout 后本地存在的 origin/main。
  git(repo, 'update-ref', 'refs/remotes/origin/main', newMain);
  return { repo, oldMain, oldHead, newMain, newHead };
}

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

test('PR 事件忽略 github.event.before，一律以 base 分支为基线', () => {
  const before = 'f74406d'.padEnd(40, '0');
  // #169：before 是上次推送的 head，rebase/force-push 后三点 diff 会串入 main 的改动。
  assert.deepEqual(
    pickBaseRef({ eventName: 'pull_request', pushBefore: before, pullBase: 'main' }),
    { base: 'origin/main', forced: false },
  );
  // PR 里全零 before 也不应触发强制校验（push 才需要）。
  assert.deepEqual(
    pickBaseRef({ eventName: 'pull_request', pushBefore: '0'.repeat(40), pullBase: 'release/2.34' }),
    { base: 'origin/release/2.34', forced: false },
  );
  // push 事件保持 event.before；全零 before 仍按强制校验。
  assert.deepEqual(pickBaseRef({ eventName: 'push', pushBefore: before }), {
    base: before,
    forced: false,
  });
  assert.equal(
    pickBaseRef({ eventName: 'push', pushBefore: '0'.repeat(40) }).forced,
    true,
  );
});

test('rebase 后的 PR：旧基线把 main 的发布清单改动算进来，base 分支基线不会', (t) => {
  const { repo, oldHead, newHead } = createRebasedPrScenario();
  t.after(() => rmSync(repo, { recursive: true, force: true }));

  // 复现 #169 的误报：旧 head 与新 head 的 merge-base 是旧 main，新 main 上的 2.34.3 被计入。
  assert.equal(oldHead === newHead, false);
  assert.equal(hasReleaseNotesChanges({ base: oldHead, cwd: repo }), true);
  // 修复后：基线换成 PR 目标分支，三点 diff 只剩本 PR 自己的改动。
  assert.equal(hasReleaseNotesChanges({ base: 'origin/main', cwd: repo }), false);

  // 不含 release-notes.json 的 PR → 判定 skipped（不会被 2.34.3 的已发布指纹拖红）。
  assert.equal(
    decideFingerprintGate({ stored, actual, releaseNotesChanged: false }).status,
    'skipped',
  );
});

test('含 release-notes.json 的 PR 仍严格校验指纹', (t) => {
  const { repo } = createRebasedPrScenario();
  t.after(() => rmSync(repo, { recursive: true, force: true }));

  git(repo, 'switch', '-c', 'pr-with-notes', 'origin/main');
  commitFile(repo, 'apps/web/release-notes.json', releaseNotes('2.34.4'), 'release: 2.34.4');

  assert.equal(hasReleaseNotesChanges({ base: 'origin/main', cwd: repo }), true);
  // 触及发布清单 → 不再跳过：指纹不一致必须失败，一致才通过。
  assert.equal(decideFingerprintGate({ stored, actual, releaseNotesChanged: true }).status, 'failed');
  assert.equal(
    decideFingerprintGate({ stored: actual, actual, releaseNotesChanged: true }).status,
    'ok',
  );
});
