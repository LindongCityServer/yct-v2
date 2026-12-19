import { readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const defaultStylesUrl = new URL('../../apps/web/app/styles/', import.meta.url);

/**
 * 递归收集样式目录下的 .css 文件。
 *
 * 2026-12 起样式按路由迁入子目录（issue #156），这里必须递归；非递归读取会让
 * 子目录里的规则全部读不到，基于字符串的断言随之空跑通过。
 */
function collectCssFiles(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...collectCssFiles(path));
    else if (entry.isFile() && entry.name.endsWith('.css')) files.push(path);
  }
  return files.sort();
}

function readCssFiles(files: string[]): string {
  return files.map((file) => readFileSync(file, 'utf8')).join('\n');
}

/**
 * 读取按顺序拆分的全局样式。
 *
 * 2026-11 起 `apps/web/app/globals.css` 只剩一句拆分说明，实际规则在
 * `apps/web/app/styles/` 中由 layout.tsx 逐个 import（后续按路由分目录）。
 * 一个 .css 都读不到时直接失败，避免断言在空样式上静默通过。
 */
export function readAppStyles(stylesUrl: URL = defaultStylesUrl): string {
  const dir = fileURLToPath(stylesUrl);
  const files = collectCssFiles(dir);
  if (files.length === 0) {
    throw new Error(
      `样式校验失败：${dir} 及其子目录下没有任何 .css 文件。样式缺失或路径变更会让类名断言空跑通过，请先修正读取路径。`,
    );
  }
  return readCssFiles(files);
}

/**
 * 按文件名递归读取样式片段（例如 `20-layout.css`）。
 *
 * 按路由拆分后同名文件可能出现在多个子目录，这里按路径排序拼接；找不到时直接
 * 抛错，避免硬编码路径失效后被静默跳过。
 */
export function readAppStyleFile(fileName: string, stylesUrl: URL = defaultStylesUrl): string {
  const dir = fileURLToPath(stylesUrl);
  const files = collectCssFiles(dir).filter((file) => basename(file) === fileName);
  if (files.length === 0) {
    throw new Error(
      `样式校验失败：${dir} 及其子目录下找不到 ${fileName}。若该文件已随路由拆分改名或移动，请更新校验脚本的目标文件名。`,
    );
  }
  return readCssFiles(files);
}
