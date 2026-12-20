#!/usr/bin/env node
/**
 * Node 运行时下限校验。
 *
 * 仓库用 `node:sqlite`（Node 22.5 起提供），根 `package.json` 的 `engines.node`
 * 是唯一口径；其它工作区包声明 engines 时必须与根一致，CI 运行时的实际版本
 * 也必须满足该下限，避免「文档写 22.5、CI 跑 20」这类漂移。
 *
 * 运行：node scripts/checks/verify-node-engine.mjs
 * 退出码：0 一致；1 不一致或运行时过低。
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const rootPackage = readPackage(resolve(repoRoot, 'package.json'));

let failed = 0;

function readPackage(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/** 只接受 `>=x.y.z` 形式，其它写法一律报错，避免「看起来一致其实不同」。 */
function parseFloor(range, label = 'root package.json') {
  const text = String(range ?? '').trim();
  const match = /^>=\s*(\d+)\.(\d+)\.(\d+)$/u.exec(text);
  if (!match) {
    throw new Error(`${label} 的 engines.node 必须是 ">=x.y.z" 形式，当前为 "${text}"`);
  }
  return { text, major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

function compareVersion(left, right) {
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch;
}

function check(name, ok, detail) {
  console.log(`${ok ? '✅' : '❌'} ${name}${ok || !detail ? '' : ` — ${detail}`}`);
  if (!ok) {
    failed += 1;
  }
}

// 0. 根 engines.node 必须能被解析，否则后面的比对没有意义。
let required = null;
try {
  required = parseFloor(rootPackage.engines?.node);
} catch (error) {
  check('root package.json engines.node 格式可解析', false, error.message);
  console.log('\nNode 版本口径校验失败。');
  process.exit(1);
}

// 1. 当前运行时必须满足下限。
const current = process.versions.node.split('.').map(Number);
const runtime = { major: current[0], minor: current[1], patch: current[2] };
check(
  `运行时 Node ${process.versions.node} 满足 ${required.text}`,
  compareVersion(runtime, required) >= 0,
  `当前 ${process.versions.node}，要求 ${required.text}（node:sqlite 从 22.5 起提供）`,
);

// 2. 所有声明 engines.node 的工作区包必须与根完全一致。
const packagePaths = ['package.json'];
for (const group of ['apps', 'packages', 'integrations']) {
  for (const entry of readdirSync(resolve(repoRoot, group), { withFileTypes: true })) {
    if (entry.isDirectory() && entry.name !== 'node_modules') {
      packagePaths.push(`${group}/${entry.name}/package.json`);
    }
  }
}

const declared = [];
for (const relative of packagePaths) {
  let pkg;
  try {
    pkg = readPackage(resolve(repoRoot, relative));
  } catch {
    continue;
  }
  const range = pkg.engines?.node;
  if (!range) {
    continue;
  }
  declared.push({ relative, range });
  let floor;
  try {
    floor = parseFloor(range, relative);
  } catch (error) {
    check(`${relative} engines.node 与根一致（${required.text}）`, false, error.message);
    continue;
  }
  check(
    `${relative} engines.node 与根一致（${required.text}）`,
    compareVersion(floor, required) === 0,
    `当前为 "${range}"`,
  );
}

// 3. 至少要有根与 QQ 机器人两处声明，防止引擎声明被整体删掉。
check(
  'engines.node 声明覆盖根包与 integrations/qq-bot',
  declared.some((item) => item.relative === 'package.json') &&
    declared.some((item) => item.relative === 'integrations/qq-bot/package.json'),
  `已声明：${declared.map((item) => item.relative).join('、') || '无'}`,
);

if (failed > 0) {
  console.log(`\nNode 版本口径校验失败：${failed} 项。`);
  process.exit(1);
}
console.log('\nNode 版本口径校验通过。');
