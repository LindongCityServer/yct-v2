/**
 * 重新拉取生产端地图 POI，并生成初级翻译种子。
 *
 * 用法：
 *   pnpm map:pois:sync                 # 只拉取快照并输出统计
 *   pnpm map:pois:sync -- --write-seed # 同时更新 apps/web/lib/data/map-poi-translations.seed.json
 *   pnpm map:pois:sync -- --url https://.../api/map/markers
 *   pnpm map:pois:sync -- --file tmp/markers.json
 *
 * 安全边界：只读取生产端公开地图标记接口；不写生产数据、不读取翻译仓储。
 * 现有生产译名（localizedLabels）会被原样保留，只给缺失语种补初级翻译。
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { LocalizedLabelMap } from '@yct/contracts';
import {
  buildMapPoiTranslationSeed,
  type ProductionMapPoiMarker,
} from '../apps/web/lib/map-poi-translation-generator';

interface ProductionMarkerResponse {
  meta?: { message?: string; sourceStatus?: string; generatedAt?: string };
  snapshot?: {
    fetchedAt?: string;
    markers?: Array<{
      id?: string;
      label?: string;
      categoryId?: string;
      localizedLabels?: LocalizedLabelMap;
    }>;
  };
  message?: string;
}

const defaultProductionUrl =
  process.env.YCT_PRODUCTION_MAP_POI_API_URL ?? 'https://yct.shangxiaoguan.top/api/map/markers';
const defaultSnapshotPath = '.yct-data/production-map-poi-snapshot.json';
const defaultSeedPath = 'apps/web/lib/data/map-poi-translations.seed.json';

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    printUsage();
    return;
  }
  const sourceUrl = args.file ? `file:${args.file}` : (args.url ?? defaultProductionUrl);
  const payload = args.file
    ? (JSON.parse(await readFile(args.file, 'utf8')) as ProductionMarkerResponse)
    : await fetchProductionMarkers(sourceUrl);
  const markers = normalizeMarkers(payload);
  if (markers.length === 0) {
    throw new Error('生产端没有返回可用的地图标记点。');
  }

  const snapshotPath = path.resolve(args.output ?? defaultSnapshotPath);
  await mkdir(path.dirname(snapshotPath), { recursive: true });
  await writeFile(snapshotPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');

  const seed = buildMapPoiTranslationSeed({
    markers,
    generatedAt: new Date().toISOString(),
    sourceUrl,
  });
  const seedPath = path.resolve(args.seed ?? defaultSeedPath);
  if (args.writeSeed) {
    await mkdir(path.dirname(seedPath), { recursive: true });
    await writeFile(seedPath, `${JSON.stringify(seed, null, 2)}\n`, 'utf8');
  }

  const stats = summarize(markers, seed);
  console.log('生产端地图 POI 拉取完成');
  console.log(`  来源        ${sourceUrl}`);
  console.log(`  快照        ${path.relative(process.cwd(), snapshotPath)}`);
  console.log(`  标记点      ${stats.totalMarkers}`);
  console.log(`  可翻译名称  ${stats.totalLabels}`);
  console.log(
    `  生产已有译名 ${stats.preservedLabels}（${stats.preservedLocales.en} en / ${stats.preservedLocales.zhHant} zh-Hant）`,
  );
  console.log(`  一次性译名表 ${seed.dictionaryLabels}`);
  console.log(`  规则兜底    ${seed.fallbackLabels}`);
  console.log(`  初级补译    ${stats.generatedLabels}`);
  console.log(`  生成记录    ${seed.records.length}`);
  if (args.writeSeed) {
    console.log(`  种子        ${path.relative(process.cwd(), seedPath)}`);
  } else {
    console.log('  种子        未写入（加 --write-seed 更新）');
  }
  console.log('分类分布');
  for (const [category, count] of Object.entries(stats.byCategory).sort(
    (left, right) => right[1] - left[1],
  )) {
    console.log(`  ${category.padEnd(18)} ${count}`);
  }
  if (args.sample) {
    console.log('样例');
    for (const record of seed.records.slice(0, args.sample)) {
      console.log(
        `  ${record.sourceText} -> ${record.localizedLabels.en ?? ''} / ${
          record.localizedLabels['zh-Hant'] ?? ''
        }`,
      );
    }
  }
}

async function fetchProductionMarkers(url: string): Promise<ProductionMarkerResponse> {
  const response = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    throw new Error(`生产端地图 POI 接口返回 HTTP ${response.status}：${url}`);
  }
  const payload = (await response.json()) as ProductionMarkerResponse;
  if (!Array.isArray(payload.snapshot?.markers)) {
    throw new Error(`生产端地图 POI 响应缺少 snapshot.markers：${url}`);
  }
  return payload;
}

function normalizeMarkers(payload: ProductionMarkerResponse): ProductionMapPoiMarker[] {
  return (payload.snapshot?.markers ?? []).flatMap((marker) => {
    const id = typeof marker.id === 'string' ? marker.id : '';
    const label = typeof marker.label === 'string' ? marker.label : '';
    if (!id || !label.trim()) {
      return [];
    }
    return [
      {
        id,
        label,
        categoryId: marker.categoryId,
        localizedLabels: marker.localizedLabels,
      },
    ];
  });
}

function summarize(
  markers: ProductionMapPoiMarker[],
  seed: {
    records: Array<{ localizedLabels: LocalizedLabelMap }>;
    preservedLabels: number;
    generatedLabels: number;
  },
) {
  const byCategory: Record<string, number> = {};
  for (const marker of markers) {
    const category = marker.categoryId ?? 'unknown';
    byCategory[category] = (byCategory[category] ?? 0) + 1;
  }
  const preservedLocales = { en: 0, zhHant: 0 };
  for (const marker of markers) {
    if (marker.localizedLabels?.en) {
      preservedLocales.en += 1;
    }
    if (marker.localizedLabels?.['zh-Hant']) {
      preservedLocales.zhHant += 1;
    }
  }
  return {
    totalMarkers: markers.length,
    totalLabels: new Set(markers.map((marker) => marker.label.trim())).size,
    preservedLabels: seed.preservedLabels,
    preservedLocales,
    generatedLabels: seed.generatedLabels,
    byCategory,
  };
}

function parseArgs(argv: string[]): {
  url?: string;
  file?: string;
  output?: string;
  seed?: string;
  writeSeed: boolean;
  sample: number;
  help: boolean;
} {
  const result = {
    url: undefined as string | undefined,
    file: undefined as string | undefined,
    output: undefined as string | undefined,
    seed: undefined as string | undefined,
    writeSeed: false,
    sample: 0,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--write-seed') {
      result.writeSeed = true;
    } else if (arg === '--help' || arg === '-h') {
      result.help = true;
    } else if (arg === '--url') {
      result.url = argv[++index];
    } else if (arg === '--file') {
      result.file = argv[++index];
    } else if (arg === '--output') {
      result.output = argv[++index];
    } else if (arg === '--seed') {
      result.seed = argv[++index];
    } else if (arg === '--sample') {
      result.sample = Math.max(0, Number(argv[++index]) || 0);
    } else if (arg.startsWith('--url=')) {
      result.url = arg.slice('--url='.length);
    } else if (arg.startsWith('--file=')) {
      result.file = arg.slice('--file='.length);
    } else if (arg.startsWith('--output=')) {
      result.output = arg.slice('--output='.length);
    } else if (arg.startsWith('--seed=')) {
      result.seed = arg.slice('--seed='.length);
    } else if (arg.startsWith('--sample=')) {
      result.sample = Math.max(0, Number(arg.slice('--sample='.length)) || 0);
    } else {
      throw new Error(`未知参数：${arg}`);
    }
  }
  return result;
}

function printUsage(): void {
  console.log(`重新拉取生产端地图 POI 并生成初级翻译种子

用法：
  pnpm map:pois:sync [选项]

选项：
  --url <url>       生产端地图标记接口，默认 ${defaultProductionUrl}
  --file <path>     改为读取本地响应快照（联调/离线生成）
  --output <path>   保存生产快照，默认 ${defaultSnapshotPath}
  --seed <path>     翻译种子输出路径，默认 ${defaultSeedPath}
  --write-seed      写入翻译种子文件
  --sample <n>      打印前 n 条生成样例
  --help            显示帮助`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
