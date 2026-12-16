#!/usr/bin/env node
/**
 * 带硬超时的校验运行器。
 *
 * 长任务（例如 `verify-qq-bot-materials.ts` 要拉取 OpenMap / 生产数据）在 CI 上
 * 不能被无限期拖住：超过 `--timeout` 秒就终止子进程并按 124 退出，调用方（CI 或
 * 本地脚本）能明确区分「超时」和「用例失败」。
 *
 * 运行：
 *   node scripts/run-with-timeout.mjs --timeout 900 -- pnpm exec tsx --test foo.ts
 * 退出码：子进程退出码；超时 124；参数错误 2。
 */
import { spawn } from 'node:child_process';

const USAGE = `用法：node scripts/run-with-timeout.mjs --timeout <秒> -- <命令> [参数...]`;

function parseArgs(argv) {
  const separator = argv.indexOf('--');
  if (separator === -1) {
    throw new Error(`缺少 "--" 分隔符。\n${USAGE}`);
  }
  const options = argv.slice(0, separator);
  const command = argv.slice(separator + 1);
  let timeoutSeconds = null;
  for (let index = 0; index < options.length; index += 1) {
    if (options[index] === '--timeout') {
      timeoutSeconds = Number(options[index + 1]);
      index += 1;
    } else {
      throw new Error(`未知参数：${options[index]}\n${USAGE}`);
    }
  }
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    throw new Error(`--timeout 需要正整数秒。\n${USAGE}`);
  }
  if (command.length === 0) {
    throw new Error(`缺少要执行的命令。\n${USAGE}`);
  }
  return { timeoutSeconds, command };
}

let parsed;
try {
  parsed = parseArgs(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exit(2);
}

const { timeoutSeconds, command } = parsed;
const startedAt = Date.now();
console.log(`▶ 运行（超时 ${timeoutSeconds}s）：${command.join(' ')}`);

const child = spawn(command[0], command.slice(1), {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  // POSIX 下放进独立进程组，超时时整组杀掉：只杀直接子进程会留下 pnpm/tsx 派生的孙进程继续跑。
  detached: process.platform !== 'win32',
});

/** 终止整棵进程树：先进程组 SIGTERM，宽限期后 SIGKILL；Windows 退回单进程 kill。 */
function killTree(signal) {
  if (process.platform === 'win32' || !child.pid) {
    child.kill(signal);
    return;
  }
  try {
    process.kill(-child.pid, signal);
  } catch {
    child.kill(signal);
  }
}

let timedOut = false;
const timer = setTimeout(() => {
  timedOut = true;
  console.error(`\n✖ 超过 ${timeoutSeconds}s 未结束，终止子进程组。`);
  killTree('SIGTERM');
  setTimeout(() => killTree('SIGKILL'), 5000).unref();
}, timeoutSeconds * 1000);

child.on('exit', (code, signal) => {
  clearTimeout(timer);
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1);
  if (timedOut) {
    console.error(`✖ 超时退出：耗时 ${elapsed}s（上限 ${timeoutSeconds}s）。`);
    process.exit(124);
  }
  if (signal) {
    console.error(`✖ 被信号 ${signal} 终止：耗时 ${elapsed}s。`);
    process.exit(1);
  }
  console.log(`✔ 子进程退出码 ${code}：耗时 ${elapsed}s。`);
  process.exit(code ?? 1);
});

child.on('error', (error) => {
  clearTimeout(timer);
  console.error(`✖ 无法启动子进程：${error.message}`);
  process.exit(1);
});
