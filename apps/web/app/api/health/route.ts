import { NextResponse } from 'next/server';
import { readAdministrativeAreaStoreHealth } from '../../../lib/administrative-area-store';
import { appBasePath } from '../../../lib/app-paths';
import { readInternalTaskHealth } from '../../../lib/internal-task-health';
import { readMapMarkerSnapshotHealth } from '../../../lib/map-marker-snapshot-health';
import { readTransitDataStoreHealth } from '../../../lib/transit-data-store';
import { scheduleQqBotMaterialWarmup } from '../../../lib/qq-bot-material-warmup';
import { readRuntimeConfig } from '../../../lib/runtime-config';

export async function GET() {
  // 部署冒烟检查与监控都会先打健康接口：借这里在后台预热物料候选池，
  // 避免网页/机器人重启后的第一个 /盲盒 撞上完整冷启动。
  scheduleQqBotMaterialWarmup('health');
  const config = readRuntimeConfig();
  const administrativeAreas = await readAdministrativeAreaStoreHealth();
  const transitData = await readTransitDataStoreHealth();
  const mapMarkerSnapshot = await readMapMarkerSnapshotHealth();
  const internalTask = await readInternalTaskHealth();
  return NextResponse.json({
    ok: true,
    name: 'Yuchengtong',
    abbreviation: 'YCT',
    buildId: process.env.NEXT_PUBLIC_YCT_BUILD_ID ?? 'dev',
    releaseVersion: process.env.NEXT_PUBLIC_YCT_RELEASE_VERSION ?? '2.0.0',
    basePath: appBasePath || '/',
    siteUrl: config.siteUrl,
    ldpassConfigured: Boolean(config.ldpassBaseUrl && config.ldpassClientId),
    administrativeAreas,
    transitData,
    mapMarkerSnapshot,
    internalTask,
  });
}
