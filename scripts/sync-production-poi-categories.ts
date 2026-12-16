/**
 * 从生产端下载 POI 分类数据（名称、语义色、图标文件），生成离线可核对的快照。
 *
 * 用法：
 *   pnpm map:poi-categories:sync
 *   pnpm map:poi-categories:sync -- --out artifacts/production-poi-categories-20261209
 *   pnpm map:poi-categories:sync -- --no-icons
 *   pnpm map:poi-categories:sync -- --url https://yct.shangxiaoguan.top/api/map/poi-categories
 *
 * 安全边界：只读生产端公开的 POI 分类接口和旧地图图标静态资源，不写生产数据。
 *
 * 产物（默认写入 artifacts/production-poi-categories-<YYYYMMDD>/）：
 *   - poi-categories.json   生产端原始响应，原样保存
 *   - semantic-colors.json  归一化后的分类表：名称、生效语义色、色值来源、图标清单
 *   - manifest.json         拉取元信息、图标下载结果、缺失语义色统计
 *   - icons/                全部分类图标文件（按原文件名保存）
 * 同时把原始响应写入 .yct-data/production-poi-categories.json，便于本机运行时复用。
 */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

interface ProductionPoiCategory {
  id?: string;
  name?: string;
  color?: string;
  sortOrder?: number;
  acceptsPublicSubmissions?: boolean;
  iconMapping?: {
    categoryId?: string;
    defaultIconFileName?: string;
    iconFileNames?: string[];
  };
}

interface ProductionPoiCategoryResponse {
  meta?: { generatedAt?: string; sourceStatus?: string; message?: string };
  items?: ProductionPoiCategory[];
  iconBaseUrl?: string;
  message?: string;
}

interface SemanticColorEntry {
  id: string;
  name: string;
  sortOrder: number;
  acceptsPublicSubmissions: boolean;
  /** 实际生效的语义色（#RRGGBB）。 */
  color: string;
  /** production = 生产端已配置；token = 语义 token 兜底；builtin = 内置地图分类色；derived = 由同义分类推导。 */
  colorSource: 'production' | 'token' | 'builtin' | 'derived';
  colorNote?: string;
  defaultIconFileName: string;
  iconFileNames: string[];
}

const defaultProductionUrl =
  process.env.YCT_PRODUCTION_POI_CATEGORIES_API_URL ??
  'https://yct.shangxiaoguan.top/api/map/poi-categories';
/** 旧地图静态资源根：裸文件名（如 road.png）从这里取。 */
const defaultIconBaseUrl = process.env.YCT_UNMINED_MAP_BASE_URL ?? 'https://map.shangxiaoguan.top/';
const defaultSnapshotPath = '.yct-data/production-poi-categories.json';

/**
 * 生产端尚未配置 color 的分类兜底色。顺序：语义 token > 内置地图分类色 > 同名分类推导。
 * 这些色值不是随手编的，来源都写在 colorNote 里，方便后台上色时复核。
 */
const categoryColorFallbacks: Record<
  string,
  { color: string; source: SemanticColorEntry['colorSource']; note: string }
> = {
  road: { color: '#7A8684', source: 'token', note: '语义色 text-muted（与问一问卡片道路色一致）' },
  'metro-entrance': {
    color: '#078DED',
    source: 'derived',
    note: '由 metro-station 语义色推导，出入口与所属地铁站同色',
  },
  'bus-stop': {
    color: '#2584E8',
    source: 'token',
    note: '语义色 secondary（与问一问卡片公交站色一致）',
  },
  'ordinary-entrance': { color: '#168F78', source: 'token', note: '语义色 primary' },
  'tram-station': { color: '#C64255', source: 'token', note: '语义色 tram（有轨电车）' },
  'pedestrian-path': {
    color: '#7A8684',
    source: 'token',
    note: '语义色 text-muted（步行路与道路同族）',
  },
  residence: { color: '#7C8CA6', source: 'builtin', note: '内置地图分类色' },
  industry: { color: '#8B7863', source: 'builtin', note: '内置地图分类色' },
};

interface DownloadedIcon {
  categoryId: string;
  fileName: string;
  sourceUrl: string;
  storedName: string;
  status: 'downloaded' | 'reused' | 'failed';
  mimeType?: string;
  sizeBytes?: number;
  sha256?: string;
  error?: string;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    return;
  }

  const response = await fetchCategories(args.url);
  const items = Array.isArray(response.items) ? response.items : [];
  if (items.length === 0) {
    throw new Error('生产端没有返回可用的 POI 分类。');
  }

  const outDir = path.resolve(
    args.out ?? `artifacts/production-poi-categories-${formatDate(new Date())}`,
  );
  const iconsDir = path.join(outDir, 'icons');
  await mkdir(outDir, { recursive: true });
  if (!args.noIcons) {
    await mkdir(iconsDir, { recursive: true });
  }

  await writeJson(path.join(outDir, 'poi-categories.json'), response);
  await writeJson(path.resolve(args.snapshot ?? defaultSnapshotPath), response);

  const semanticColors = buildSemanticColorTable(items);
  const iconDownloads: DownloadedIcon[] = [];
  const seenIconFileNames = new Set<string>();

  if (!args.noIcons) {
    for (const category of semanticColors) {
      for (const fileName of category.iconFileNames) {
        const sourceUrl = resolveIconUrl(fileName, args.iconBase);
        const storedName = safeIconFileName(fileName);
        const key = storedName.toLowerCase();
        if (seenIconFileNames.has(key)) {
          iconDownloads.push({
            categoryId: category.id,
            fileName,
            sourceUrl,
            storedName,
            status: 'reused',
          });
          continue;
        }
        seenIconFileNames.add(key);
        try {
          const bytes = await fetchBytes(sourceUrl);
          const mimeType = sniffImageMimeType(bytes);
          if (!mimeType) {
            throw new Error(`响应不是可识别的图片（${bytes.byteLength} 字节）`);
          }
          await writeFile(path.join(iconsDir, storedName), bytes);
          iconDownloads.push({
            categoryId: category.id,
            fileName,
            sourceUrl,
            storedName,
            status: 'downloaded',
            mimeType,
            sizeBytes: bytes.byteLength,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          });
        } catch (error) {
          iconDownloads.push({
            categoryId: category.id,
            fileName,
            sourceUrl,
            storedName,
            status: 'failed',
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  const manifest = {
    fetchedAt: new Date().toISOString(),
    sourceUrl: args.url,
    productionGeneratedAt: response.meta?.generatedAt,
    productionSourceStatus: response.meta?.sourceStatus,
    iconBaseUrl: args.iconBase,
    iconDownloadEnabled: !args.noIcons,
    categoryCount: semanticColors.length,
    colorsFromProduction: semanticColors.filter((item) => item.colorSource === 'production').length,
    colorsFilledByFallback: semanticColors.filter((item) => item.colorSource !== 'production')
      .length,
    iconCount: iconDownloads.filter((item) => item.status === 'downloaded').length,
    iconFailures: iconDownloads.filter((item) => item.status === 'failed').length,
    iconDownloads,
  };

  await writeJson(path.join(outDir, 'semantic-colors.json'), {
    generatedAt: manifest.fetchedAt,
    sourceUrl: args.url,
    iconBaseUrl: args.iconBase,
    items: semanticColors,
  });
  await writeJson(path.join(outDir, 'manifest.json'), manifest);

  console.log('生产端 POI 分类数据拉取完成');
  console.log(`  来源        ${args.url}`);
  console.log(`  输出        ${path.relative(process.cwd(), outDir)}`);
  console.log(
    `  快照        ${path.relative(process.cwd(), path.resolve(args.snapshot ?? defaultSnapshotPath))}`,
  );
  console.log(`  分类        ${semanticColors.length}`);
  console.log(`  生产语义色  ${manifest.colorsFromProduction}`);
  console.log(`  兜底语义色  ${manifest.colorsFilledByFallback}`);
  if (!args.noIcons) {
    console.log(`  图标        ${manifest.iconCount} 个下载成功，${manifest.iconFailures} 个失败`);
    for (const failure of iconDownloads.filter((item) => item.status === 'failed')) {
      console.log(`    失败 ${failure.fileName}: ${failure.error}`);
    }
  }
  console.log('分类语义色');
  for (const item of semanticColors) {
    const tag = item.colorSource === 'production' ? '' : ` [${item.colorSource}]`;
    console.log(`  ${item.id.padEnd(18)} ${item.name.padEnd(10)} ${item.color}${tag}`);
  }
  if (manifest.iconFailures > 0) {
    process.exitCode = 1;
  }
}

function buildSemanticColorTable(items: ProductionPoiCategory[]): SemanticColorEntry[] {
  return items
    .map((item) => {
      const id = String(item.id ?? '').trim();
      if (!id) {
        return undefined;
      }
      const iconFileNames = Array.from(
        new Set(
          (item.iconMapping?.iconFileNames ?? []).filter(
            (fileName): fileName is string => typeof fileName === 'string' && fileName.length > 0,
          ),
        ),
      );
      const fallback = categoryColorFallbacks[id];
      const productionColor = normalizeColor(item.color);
      const color = productionColor ?? fallback?.color ?? '#7A8684';
      const colorSource: SemanticColorEntry['colorSource'] = productionColor
        ? 'production'
        : (fallback?.source ?? 'token');
      return {
        id,
        name: String(item.name ?? id),
        sortOrder: Number.isFinite(item.sortOrder) ? Number(item.sortOrder) : 0,
        acceptsPublicSubmissions: item.acceptsPublicSubmissions !== false,
        color,
        colorSource,
        ...(productionColor || !fallback ? {} : { colorNote: fallback.note }),
        defaultIconFileName: String(
          item.iconMapping?.defaultIconFileName ?? iconFileNames[0] ?? '',
        ),
        iconFileNames,
      } satisfies SemanticColorEntry;
    })
    .filter((item): item is SemanticColorEntry => Boolean(item))
    .sort((left, right) => left.sortOrder - right.sortOrder || left.id.localeCompare(right.id));
}

function normalizeColor(value: string | undefined): string | undefined {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  // 后台「地图色」允许 #RRGGBB 或 #RRGGBBAA，与 packages/schemas 的 colorWithAlphaSchema 一致。
  return /^#[0-9A-Fa-f]{6}(?:[0-9A-Fa-f]{2})?$/u.test(trimmed) ? trimmed.toUpperCase() : undefined;
}

function resolveIconUrl(fileName: string, iconBaseUrl: string): string {
  if (/^https?:\/\//iu.test(fileName)) {
    return fileName;
  }
  if (fileName.startsWith('/')) {
    return new URL(fileName, defaultProductionUrl).toString();
  }
  return new URL(fileName, iconBaseUrl).toString();
}

/** 图标文件名可能带 /api/map/poi-icons/ 前缀；落盘只用最后一段，避免路径穿越。 */
function safeIconFileName(fileName: string): string {
  const base = fileName.split('/').filter(Boolean).at(-1) ?? 'icon.png';
  return base.replace(/[^0-9A-Za-z._-]/gu, '_');
}

function sniffImageMimeType(bytes: Uint8Array): string | undefined {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    return 'image/png';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }
  if (bytes.length >= 6 && bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return 'image/gif';
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp';
  }
  const head = new TextDecoder().decode(bytes.slice(0, 256)).trimStart().toLowerCase();
  if (head.startsWith('<svg') || head.startsWith('<?xml')) {
    return 'image/svg+xml';
  }
  return undefined;
}

async function fetchCategories(url: string): Promise<ProductionPoiCategoryResponse> {
  const response = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`生产端 POI 分类接口返回 HTTP ${response.status}：${url}`);
  }
  const payload = (await response.json()) as ProductionPoiCategoryResponse;
  if (!Array.isArray(payload.items)) {
    throw new Error(`生产端 POI 分类响应缺少 items：${url}`);
  }
  return payload;
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  const response = await fetch(url, {
    headers: { accept: 'image/*,*/*;q=0.8' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

async function writeJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function formatDate(date: Date): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}${month}${day}`;
}

interface ParsedArgs {
  url: string;
  iconBase: string;
  out?: string;
  snapshot?: string;
  noIcons: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): ParsedArgs {
  const result: ParsedArgs = {
    url: defaultProductionUrl,
    iconBase: defaultIconBaseUrl,
    noIcons: false,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const next = () => argv[++index];
    switch (argument) {
      case '--url':
        result.url = next() ?? result.url;
        break;
      case '--icon-base':
        result.iconBase = next() ?? result.iconBase;
        break;
      case '--out':
        result.out = next();
        break;
      case '--snapshot':
        result.snapshot = next();
        break;
      case '--no-icons':
        result.noIcons = true;
        break;
      case '--help':
      case '-h':
        result.help = true;
        break;
      default:
        throw new Error(`未知参数：${argument}`);
    }
  }
  return result;
}

function printUsage(): void {
  console.log(`用法：pnpm map:poi-categories:sync [选项]

选项：
  --url <url>         生产端 POI 分类接口，默认 ${defaultProductionUrl}
  --icon-base <url>   旧地图静态图标根地址，默认 ${defaultIconBaseUrl}
  --out <dir>         输出目录，默认 artifacts/production-poi-categories-<YYYYMMDD>
  --snapshot <path>   原始响应快照路径，默认 ${defaultSnapshotPath}
  --no-icons          只拉分类 JSON，不下载图标
  -h, --help          显示本帮助`);
}

void main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
