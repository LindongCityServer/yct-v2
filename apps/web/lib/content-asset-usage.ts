import type { ContentAsset } from '@yct/contracts';
import { appBasePath } from './app-paths';
import { parseMarkdownBlocks } from './editor/markdown-blocks';

export interface ContentAssetUsage {
  cover: boolean;
  bodyCount: number;
}

function isManagedPath(path: string) {
  return path.startsWith('/content-assets/') || path.startsWith('/legacy-assets/');
}

/** 本站素材的相对路径、带部署前缀的路径及绝对地址共用一个键；查询串不是文件名。 */
function assetKey(value: string): string {
  if (!value.trim()) return '';
  try {
    const url = new URL(value.trim(), 'https://yct.local');
    let path = decodeURIComponent(url.pathname);
    if (appBasePath && path.startsWith(`${appBasePath}/`)) path = path.slice(appBasePath.length);
    if (isManagedPath(path)) return path;
    url.hash = '';
    return url.href;
  } catch {
    return value.trim();
  }
}

/** 和正文渲染共用块解析，避免把代码示例、隐藏的 UI 指令当成素材。 */
function collectUsage(markdown: string, coverImageUrl?: string) {
  const usage = new Map<string, ContentAssetUsage>();
  const coverKey = assetKey(coverImageUrl ?? '');
  if (coverKey) usage.set(coverKey, { cover: true, bodyCount: 0 });
  const add = (url: string) => {
    const key = assetKey(url.trim().replace(/\s+"[^"]*"$/, ''));
    if (!key) return;
    const entry = usage.get(key) ?? { cover: false, bodyCount: 0 };
    entry.bodyCount++;
    usage.set(key, entry);
  };
  const collectInline = (text: string) => {
    // 对齐 MarkdownBlocks 的行内 token 顺序：加粗和行内代码内部不再嵌套渲染链接。
    for (const match of text.matchAll(/!?\[[^\]]+\]\(([^)]+)\)|\*\*[^*]+\*\*|`[^`]+`/g)) {
      if (match[1]) add(match[1]);
    }
  };
  for (const block of parseMarkdownBlocks(markdown)) {
    switch (block.type) {
      case 'image':
        add(block.src);
        break;
      case 'heading':
      case 'paragraph':
        collectInline(block.text);
        break;
      case 'list':
        block.items.forEach(collectInline);
        break;
      case 'quote':
        block.lines.forEach(collectInline);
        break;
      case 'table':
        block.headers.forEach(collectInline);
        block.rows.forEach((row) => row.forEach(collectInline));
        break;
    }
  }
  return usage;
}

export function createContentAssetUsageLookup(markdown: string, coverImageUrl?: string) {
  const usage = collectUsage(markdown, coverImageUrl);
  return (assetUrl: string): ContentAssetUsage =>
    usage.get(assetKey(assetUrl)) ?? { cover: false, bodyCount: 0 };
}

export function getContentAssetUsage(
  markdown: string,
  coverImageUrl: string | undefined,
  assetUrl: string,
) {
  return createContentAssetUsageLookup(markdown, coverImageUrl)(assetUrl);
}

export type ContentAssetIndex = ReadonlyMap<string, ContentAsset[]>;

/** 列表中多篇文章共享一次索引；同一地址的多条历史记录均须校验。 */
export function buildContentAssetIndex(assets: ContentAsset[]): ContentAssetIndex {
  const index = new Map<string, ContentAsset[]>();
  for (const asset of assets) {
    const key = assetKey(asset.url);
    const entries = index.get(key);
    if (entries) entries.push(asset);
    else index.set(key, [asset]);
  }
  return index;
}

/** 只从当前可见引用反查待审核对象，不信任客户端传来的关联/备用 ID。 */
export function resolveContentAssetUsage(
  markdown: string,
  coverImageUrl: string | undefined,
  index: ContentAssetIndex,
) {
  const assets: ContentAsset[] = [];
  const missingPaths: string[] = [];
  const blockers: string[] = [];
  for (const [key, usage] of collectUsage(markdown, coverImageUrl)) {
    const matches = index.get(key);
    const source = usage.cover ? (usage.bodyCount ? '封面及正文' : '封面') : '正文';
    if (!matches && isManagedPath(key)) {
      missingPaths.push(key);
      blockers.push(`${source}素材「${key}」未找到`);
    }
    for (const asset of matches ?? []) {
      assets.push(asset);
      if (asset.status === 'approved') continue;
      const status = { pending_review: '待审核', rejected: '已驳回', archived: '已归档' }[
        asset.status
      ];
      blockers.push(`${source}素材「${asset.fileName || asset.id}」${status ?? '未通过审核'}`);
    }
  }
  return { assets, missingPaths, blockers };
}
