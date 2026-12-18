#!/usr/bin/env node
/**
 * 跨平台包装器：调用 `generate-web-font-subsets.py` 生成 HarmonyOS / Telegraph 的 woff2 分片。
 *
 * 生成期依赖 Python 3 + fonttools[woff]（含 brotli），只在开发/发布机执行：
 *   python3 -m venv .yct-data/fonttools-venv
 *   .yct-data/fonttools-venv/bin/pip install "fonttools[woff]"
 *   pnpm fonts:web:sync
 *
 * CI 只跑 Node 侧的 `pnpm fonts:web:check`，不需要 Python。
 * `--check` 会重新分片到临时目录并与仓库内生成物逐字节比对，用于确认「生成物与源字体一致」。
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const workspaceRoot = resolve(import.meta.dirname, '..', '..');
const generatorPath = join(workspaceRoot, 'scripts', 'fonts', 'generate-web-font-subsets.py');
const checkMode = process.argv.includes('--check');

const pythonCandidates = [
  join(workspaceRoot, '.yct-data', 'fonttools-venv', 'bin', 'python'),
  join(workspaceRoot, '.yct-data', 'fonttools-venv', 'Scripts', 'python.exe'),
  process.env.YCT_PYTHON,
  'python3',
  'python',
  'py',
].filter(Boolean);

function resolvePython() {
  for (const candidate of pythonCandidates) {
    if (candidate.includes('/') || candidate.includes('\\')) {
      if (!existsSync(candidate)) {
        continue;
      }
    }
    const probe = spawnSync(candidate, ['-c', 'import fontTools, brotli'], {
      encoding: 'utf8',
      shell: false,
    });
    if (probe.status === 0) {
      return candidate;
    }
  }
  return null;
}

const python = resolvePython();
if (!python) {
  console.error(
    [
      '未找到带 fonttools[woff] 的 Python。请先在仓库根目录执行：',
      '  python3 -m venv .yct-data/fonttools-venv',
      '  .yct-data/fonttools-venv/bin/pip install "fonttools[woff]"',
      'Windows 下把 bin 换成 Scripts，python 换成 python.exe。',
    ].join('\n'),
  );
  process.exit(1);
}

const args = [generatorPath];
if (checkMode) {
  args.push('--check');
}
const result = spawnSync(python, args, { stdio: 'inherit', cwd: workspaceRoot });
if (result.error) {
  console.error(`字体分片命令执行失败：${result.error.message}`);
  process.exit(1);
}
process.exit(result.status ?? 1);
