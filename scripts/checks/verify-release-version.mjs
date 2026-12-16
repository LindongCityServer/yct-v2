#!/usr/bin/env node
/**
 * 版本号单一来源校验。
 *
 * `apps/web/release-notes.json` 的最新版本是唯一真源；根包、Web 包、QQ 机器人包的
 * `version` 与 CHANGELOG 的最新版本段都必须与它一致，否则发布说明与产物对不上。
 * 同时校验 CHANGELOG 没有重复版本段（历史上出现过整段重复）。
 *
 * 运行：node scripts/checks/verify-release-version.mjs
 * 退出码：0 一致；1 不一致；2 文件缺失或格式错误。
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const notesPath = resolve(repoRoot, 'apps/web/release-notes.json');
const changelogPath = resolve(repoRoot, 'CHANGELOG.md');
const versionedPackages = [
  'package.json',
  'apps/web/package.json',
  'integrations/qq-bot/package.json',
];

let failed = 0;

function check(name, ok, detail) {
  console.log(`${ok ? '✅' : '❌'} ${name}${ok || !detail ? '' : ` — ${detail}`}`);
  if (!ok) {
    failed += 1;
  }
}

for (const path of [notesPath, changelogPath]) {
  if (!existsSync(path)) {
    console.error(`找不到文件：${path}`);
    process.exit(2);
  }
}

let notes;
try {
  notes = JSON.parse(readFileSync(notesPath, 'utf8'));
} catch (error) {
  console.error(`无法解析 ${notesPath}：${error.message}`);
  process.exit(2);
}

const latest = Array.isArray(notes.releases) ? notes.releases[0] : null;
if (!latest?.version) {
  console.error('apps/web/release-notes.json 没有最新版本记录。');
  process.exit(2);
}
console.log(`版本真源：apps/web/release-notes.json → ${latest.version}`);

for (const relative of versionedPackages) {
  const absolute = resolve(repoRoot, relative);
  if (!existsSync(absolute)) {
    check(`${relative} 存在`, false, '文件缺失');
    continue;
  }
  const pkg = JSON.parse(readFileSync(absolute, 'utf8'));
  check(
    `${relative} version 与真源一致（${latest.version}）`,
    pkg.version === latest.version,
    `当前为 ${pkg.version ?? '未声明'}`,
  );
}

const changelog = readFileSync(changelogPath, 'utf8').replace(/\r\n/gu, '\n');
const headings = [...changelog.matchAll(/^## (.+)$/gmu)].map((match) => match[1].trim());
const versions = headings.map((heading) => /^(\d+\.\d+\.\d+)/u.exec(heading)?.[1]).filter(Boolean);

check(
  'CHANGELOG 最新版本段与真源一致',
  versions[0] === latest.version,
  `当前最新为 ${versions[0] ?? '无版本段'}`,
);

const duplicates = [
  ...new Set(versions.filter((version, index) => versions.indexOf(version) !== index)),
];
check('CHANGELOG 没有重复版本段', duplicates.length === 0, `重复：${duplicates.join('、')}`);

const notesVersions = notes.releases.map((release) => release.version);
const duplicateNotes = [
  ...new Set(notesVersions.filter((version, index) => notesVersions.indexOf(version) !== index)),
];
check(
  'release-notes.json 没有重复版本',
  duplicateNotes.length === 0,
  `重复：${duplicateNotes.join('、')}`,
);

// releasedAt 决定 CHANGELOG 版本段的排序与 changelog:check 的区间边界，倒序被破坏会算错区间。
const outOfOrder = notes.releases
  .map((release, index) => ({ release, index }))
  .filter(({ release, index }) => {
    if (index === 0) {
      return false;
    }
    const previous = new Date(notes.releases[index - 1].releasedAt).getTime();
    return new Date(release.releasedAt).getTime() > previous;
  });
check(
  'release-notes.json 按 releasedAt 倒序',
  outOfOrder.length === 0,
  `乱序：${outOfOrder.map(({ release }) => `${release.version}@${release.releasedAt}`).join('、')}`,
);

if (failed > 0) {
  console.log(`\n版本号一致性校验失败：${failed} 项。`);
  process.exit(1);
}
console.log('\n版本号一致性校验通过。');
