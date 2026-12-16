#!/usr/bin/env node
/**
 * 只校验「本次改动触及的文件」是否已格式化。
 *
 * 背景：仓库里还有上千个历史文件没跑过 prettier，全仓 `prettier --check .` 在 main 上就是红的。
 * 直接把全仓检查放进 P0 会让所有 PR 无法合并，而把它从 CI 里删掉又等于放弃格式门禁。
 * 这里采用渐进口径：新增 / 修改的文件必须格式化，历史积压由独立的「全仓 prettier 重排」PR 清理，
 * 清理完成后再把 CI 切回全仓检查。
 *
 * 用法：
 *   node scripts/checks/verify-format-changed.mjs                 # 与 origin/$GITHUB_BASE_REF 或 origin/main 比较
 *   node scripts/checks/verify-format-changed.mjs --base origin/main
 *
 * 退出码：0 全部已格式化（或本次没有可检查文件）；1 存在未格式化文件；2 找不到基线 / prettier 不可用。
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, extname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const CHECKED_EXTENSIONS = new Set([
  '.cjs',
  '.css',
  '.html',
  '.js',
  '.json',
  '.jsx',
  '.md',
  '.mjs',
  '.scss',
  '.ts',
  '.tsx',
  '.yaml',
  '.yml',
]);

function main(argv) {
  let base = null;
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      console.log('用法：node scripts/checks/verify-format-changed.mjs [--base <git引用>]');
      return;
    }
    if (argument === '--base') {
      base = argv[index + 1]?.trim() ?? '';
      index += 1;
      if (!base) {
        console.error('--base 需要一个 git 引用，例如 origin/main。');
        process.exit(2);
      }
      continue;
    }
    console.error(`未知参数：${argument}`);
    process.exit(2);
  }

  const candidate =
    base ?? (process.env.GITHUB_BASE_REF ? `origin/${process.env.GITHUB_BASE_REF}` : 'origin/main');

  let changed = '';
  try {
    changed = execFileSync(
      'git',
      ['diff', '--name-only', '--diff-filter=ACMR', `${candidate}...HEAD`],
      {
        cwd: REPO_ROOT,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    ).trim();
  } catch {
    console.error(`✖ 无法与基线分支 ${candidate} 比较：本地没有该引用。`);
    console.error(
      '  请先 git fetch origin <branch>（CI 用 actions/checkout 的 fetch-depth: 0），或传 --base。',
    );
    process.exit(2);
  }

  const files = changed
    .split('\n')
    .map((line) => line.trim())
    .filter((path) => path && CHECKED_EXTENSIONS.has(extname(path).toLowerCase()))
    .filter((path) => existsSync(resolve(REPO_ROOT, path)));

  if (files.length === 0) {
    console.log(`没有需要格式化的改动文件（基线 ${candidate}）。`);
    return;
  }

  const prettierBin = resolve(REPO_ROOT, 'node_modules', 'prettier', 'bin', 'prettier.cjs');
  if (!existsSync(prettierBin)) {
    console.error('找不到 prettier，请先 pnpm install。');
    process.exit(2);
  }

  console.log(`检查 ${files.length} 个改动文件的格式（基线 ${candidate}）…`);
  try {
    execFileSync(process.execPath, [prettierBin, '--check', ...files], {
      cwd: REPO_ROOT,
      stdio: 'inherit',
    });
  } catch {
    console.error(
      '\n✖ 上述文件未按 prettier 格式化：本地执行 pnpm exec prettier --write <文件> 后重试。',
    );
    process.exit(1);
  }
  console.log('✅ 改动文件格式一致。');
}

// 只允许直接执行：被测试导入时不跑主流程。
const invokedDirectly =
  process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly) {
  main(process.argv.slice(2));
}

// 供单测使用：扩展名白名单是判断「该不该检查」的唯一依据。
export function isCheckedPath(path) {
  return CHECKED_EXTENSIONS.has(extname(String(path)).toLowerCase());
}
