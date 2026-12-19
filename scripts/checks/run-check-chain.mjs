/**
 * 逐条执行一组校验脚本，并聚合退出码。
 *
 * 背景：`metro:check` 原本是 `tsx a.ts && tsx b.ts && …` 的命令链，
 * 任一脚本失败都会中断整条链——例如第 13 段失配后，后面的 13 个脚本根本不会执行，
 * 一次运行只能看到第一个失败点，后续回归被长期掩盖。
 *
 * 这里改为「全部执行 + 逐条记录 + 最后聚合」：
 * - 单条失败不中断后续脚本；
 * - 每条打印 `[i/n]`、退出码与耗时，结束时汇总失败清单；
 * - 只要有一条失败，进程最终以 1 退出（CI 仍能独立看到这一步失败）；
 * - 若在 GitHub Actions 中运行，同时把汇总写入 Step Summary。
 *
 * 用法：node scripts/checks/run-check-chain.mjs <script.ts> [...]
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const require = createRequire(import.meta.url);
const tsxCli = require.resolve('tsx/cli');
const scripts = process.argv.slice(2).filter((value) => value !== '--');

if (scripts.length === 0) {
  console.error('用法：node scripts/checks/run-check-chain.mjs <script.ts> [...]');
  process.exit(1);
}

const failures = [];
for (const [index, script] of scripts.entries()) {
  const label = `[${index + 1}/${scripts.length}] ${script}`;
  console.log(`\n=== ${label} ===`);
  const startedAt = Date.now();
  const result = spawnSync(process.execPath, [tsxCli, script], {
    cwd: repoRoot,
    stdio: 'inherit',
  });
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  if (result.status === 0) {
    console.log(`--- ${label} ✅ ${elapsed}s`);
    continue;
  }
  const reason =
    result.status === null ? `signal ${result.signal ?? 'unknown'}` : `exit ${result.status}`;
  console.error(`--- ${label} ❌ ${reason} (${elapsed}s)`);
  failures.push({ script, reason });
}

const summary = [
  '',
  '═══ metro:check 汇总 ═══',
  `共 ${scripts.length} 段，通过 ${scripts.length - failures.length} 段，失败 ${failures.length} 段。`,
  ...failures.map((item) => `❌ ${item.script} (${item.reason})`),
  '',
].join('\n');
console.log(summary);

const stepSummaryPath = process.env.GITHUB_STEP_SUMMARY;
if (stepSummaryPath) {
  const lines = [
    `### metro:check：${failures.length ? `${failures.length} 段失败` : '全部通过'}`,
    '',
    `共 ${scripts.length} 段，通过 ${scripts.length - failures.length} 段，失败 ${failures.length} 段。`,
    ...failures.map((item) => `- ❌ \`${item.script}\` (${item.reason})`),
    '',
  ];
  appendFileSync(stepSummaryPath, `${lines.join('\n')}\n`);
}

if (failures.length) process.exitCode = 1;
